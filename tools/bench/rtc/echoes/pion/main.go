// pion PORT: a WebRTC echo built on Pion. See the README of the comparison for what an echo does.
package main

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/pion/datachannel"
	"github.com/pion/ice/v4"
	"github.com/pion/interceptor"
	"github.com/pion/webrtc/v4"
)

const (
	maxOffer   = 1 << 16
	maxMessage = 1 << 16
)

var opus = webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func newAPI() *webrtc.API {
	media := &webrtc.MediaEngine{}
	codec := webrtc.RTPCodecParameters{RTPCodecCapability: opus, PayloadType: 111}
	if err := media.RegisterCodec(codec, webrtc.RTPCodecTypeAudio); err != nil {
		panic(err)
	}

	loopback := net.IPv4(127, 0, 0, 1)
	socket := must(net.ListenUDP("udp4", &net.UDPAddr{IP: loopback}))
	// One socket carries every call, so it needs room for their bursts.
	_ = socket.SetReadBuffer(8 << 20)
	_ = socket.SetWriteBuffer(8 << 20)

	settings := webrtc.SettingEngine{}
	settings.SetICEUDPMux(webrtc.NewICEUDPMux(nil, socket))
	settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetIPFilter(func(ip net.IP) bool { return ip.Equal(loopback) })
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	settings.SetSCTPMaxMessageSize(maxMessage)
	settings.DetachDataChannels()

	return webrtc.NewAPI(
		webrtc.WithMediaEngine(media),
		webrtc.WithInterceptorRegistry(&interceptor.Registry{}),
		webrtc.WithSettingEngine(settings),
	)
}

func echoAudio(remote *webrtc.TrackRemote, local *webrtc.TrackLocalStaticRTP) {
	buffer := make([]byte, 1500)
	for {
		n, _, err := remote.Read(buffer)
		if err != nil {
			return
		}
		// An error here means the call is ending, which the next Read reports.
		_, _ = local.Write(buffer[:n])
	}
}

func echoData(stream datachannel.ReadWriteCloser) {
	buffer := make([]byte, maxMessage)
	for {
		n, isString, err := stream.ReadDataChannel(buffer)
		if err != nil {
			_ = stream.Close()
			return
		}
		if _, err := stream.WriteDataChannel(buffer[:n], isString); err != nil {
			return
		}
	}
}

func answer(api *webrtc.API, config webrtc.Configuration, offer string) (string, error) {
	call, err := api.NewPeerConnection(config)
	if err != nil {
		return "", err
	}
	sdp, err := negotiate(call, offer)
	if err != nil {
		_ = call.Close()
	}
	return sdp, err
}

func negotiate(call *webrtc.PeerConnection, offer string) (string, error) {
	// Pion closes the call by itself on close_notify; silence ends in Failed.
	call.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed {
			_ = call.Close()
		}
	})
	call.OnDataChannel(func(channel *webrtc.DataChannel) {
		channel.OnOpen(func() {
			// Detach only works from inside OnOpen.
			if stream, err := channel.Detach(); err == nil {
				go echoData(stream)
			}
		})
	})

	err := call.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer})
	if err != nil {
		return "", err
	}

	if strings.Contains(offer, "\nm=audio ") {
		local, err := webrtc.NewTrackLocalStaticRTP(opus, "audio", "echo")
		if err != nil {
			return "", err
		}
		sender, err := call.AddTrack(local)
		if err != nil {
			return "", err
		}
		call.OnTrack(func(remote *webrtc.TrackRemote, _ *webrtc.RTPReceiver) { echoAudio(remote, local) })
		// Drain RTCP so that it does not pile up in the sender's buffer.
		go func() {
			buffer := make([]byte, 1500)
			for {
				if _, _, err := sender.Read(buffer); err != nil {
					return
				}
			}
		}()
	}

	description, err := call.CreateAnswer(nil)
	if err != nil {
		return "", err
	}
	gathered := webrtc.GatheringCompletePromise(call)
	if err := call.SetLocalDescription(description); err != nil {
		return "", err
	}
	<-gathered
	return call.LocalDescription().SDP, nil
}

// readOffer reads one POST request and returns its body.
func readOffer(conn net.Conn) (string, error) {
	reader := bufio.NewReader(conn)
	length := 0
	for {
		line, err := reader.ReadSlice('\n')
		if err != nil {
			return "", err
		}
		header := strings.TrimSpace(string(line))
		if header == "" {
			break
		}
		name, value, _ := strings.Cut(header, ":")
		if strings.EqualFold(name, "Content-Length") {
			length, err = strconv.Atoi(strings.TrimSpace(value))
			if err != nil || length < 0 || length > maxOffer {
				return "", io.ErrShortBuffer
			}
		}
	}
	body := make([]byte, length)
	_, err := io.ReadFull(reader, body)
	return string(body), err
}

func serve(conn net.Conn, api *webrtc.API, config webrtc.Configuration) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	offer, err := readOffer(conn)
	if err != nil {
		return
	}
	sdp, err := answer(api, config, offer)
	if err != nil {
		_, _ = io.WriteString(conn, "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
		return
	}
	_, _ = io.WriteString(conn, "HTTP/1.1 201 Created\r\nContent-Type: application/sdp\r\nContent-Length: "+
		strconv.Itoa(len(sdp))+"\r\nConnection: close\r\n\r\n"+sdp)
}

func main() {
	listener := must(net.Listen("tcp4", "127.0.0.1:"+os.Args[1]))
	api := newAPI()
	// One certificate for all calls saves a key pair and a signature per call.
	key := must(ecdsa.GenerateKey(elliptic.P256(), rand.Reader))
	certificate := must(webrtc.GenerateCertificate(key))
	config := webrtc.Configuration{Certificates: []webrtc.Certificate{*certificate}}
	for {
		conn := must(listener.Accept())
		go serve(conn, api, config)
	}
}
