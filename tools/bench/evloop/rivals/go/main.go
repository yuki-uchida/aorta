// echo_go PORT sends back what it gets on 127.0.0.1:PORT, over TCP and over UDP: a goroutine for each connection.
package main

import (
	"net"
	"net/netip"
	"os"
	"strconv"
)

func echo(conn net.Conn) {
	defer conn.Close()
	buffer := make([]byte, 4096)
	for {
		n, err := conn.Read(buffer)
		if n > 0 {
			if _, werr := conn.Write(buffer[:n]); werr != nil {
				return
			}
		}
		if err != nil {
			return
		}
	}
}

func datagrams(socket *net.UDPConn) {
	buffer := make([]byte, 2048)
	for {
		n, from, err := socket.ReadFromUDPAddrPort(buffer)
		if err == nil {
			socket.WriteToUDPAddrPort(buffer[:n], from)
		}
	}
}

func main() {
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	port, err := strconv.ParseUint(os.Args[1], 10, 16)
	if err != nil || port == 0 {
		os.Exit(2)
	}
	here := netip.AddrPortFrom(netip.AddrFrom4([4]byte{127, 0, 0, 1}), uint16(port))
	listener, err := net.ListenTCP("tcp4", net.TCPAddrFromAddrPort(here))
	if err != nil {
		os.Exit(1)
	}
	socket, err := net.ListenUDP("udp4", net.UDPAddrFromAddrPort(here))
	if err != nil {
		os.Exit(1)
	}
	go datagrams(socket)
	for {
		conn, err := listener.Accept()
		if err != nil {
			os.Exit(1)
		}
		// Go sets TCP_NODELAY on every TCP connection.
		go echo(conn)
	}
}
