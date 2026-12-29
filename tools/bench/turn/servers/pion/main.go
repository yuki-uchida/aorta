// The simple TURN server of pion/turn (examples/turn-server/simple), with the settings of the comparison and a TCP
// listener beside the UDP one. Usage: pion PORT
// PION_READ_BUFFER=BYTES gives that socket a receive buffer larger than the system's, which the example doesn't.
//
// The multithreaded example of pion/turn needs SO_REUSEPORT and is built for Unix only, so there is one UDP socket
// with one reader here. Go still runs on all processors, and every allocation reads its relay in its own goroutine.
package main

import (
	"log"
	"net"
	"os"
	"strconv"

	"github.com/pion/logging"
	"github.com/pion/turn/v5"
)

const realm = "bench"

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: pion PORT")
	}
	address := net.JoinHostPort("127.0.0.1", os.Args[1])
	udp, err := net.ListenPacket("udp4", address)
	if err != nil {
		log.Fatal(err)
	}
	if bytes, err := strconv.Atoi(os.Getenv("PION_READ_BUFFER")); err == nil {
		if err := udp.(*net.UDPConn).SetReadBuffer(bytes); err != nil {
			log.Fatal(err)
		}
	}
	tcp, err := net.Listen("tcp4", address)
	if err != nil {
		log.Fatal(err)
	}
	relay := &turn.RelayAddressGeneratorStatic{RelayAddress: net.ParseIP("127.0.0.1"), Address: "127.0.0.1"}
	key := turn.GenerateAuthKey("user", realm, "pass")
	quiet := logging.NewDefaultLoggerFactory()
	quiet.DefaultLogLevel = logging.LogLevelDisabled

	_, err = turn.NewServer(turn.ServerConfig{
		Realm:         realm,
		LoggerFactory: quiet,
		AuthHandler: func(ra *turn.RequestAttributes) (string, []byte, bool) {
			return ra.Username, key, ra.Username == "user"
		},
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: udp, RelayAddressGenerator: relay}},
		ListenerConfigs:   []turn.ListenerConfig{{Listener: tcp, RelayAddressGenerator: relay}},
	})
	if err != nil {
		log.Fatal(err)
	}
	select {}
}
