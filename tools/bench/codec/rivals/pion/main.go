// Pion's Opus decoder behind the command line of the other contestants: pion WORK INPUT [OUTPUT], and
// pion hold COUNT INPUT, which holds decoders only, because the work here is decoding.
package main

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"slices"
	"strconv"
	"syscall"
	"time"
	"unsafe"

	"github.com/pion/opus"
)

const (
	frames    = 250
	minRounds = 30
	runFor    = 1500 * time.Millisecond
	holdFor   = 4 * time.Second
)

var (
	kernel32  = syscall.NewLazyDLL("kernel32.dll")
	counter   = kernel32.NewProc("QueryPerformanceCounter")
	frequency = kernel32.NewProc("QueryPerformanceFrequency")
)

// seconds reads the performance counter: the clock of the other contestants. Go's own is coarser on Windows.
func seconds() float64 {
	var now, hz int64
	counter.Call(uintptr(unsafe.Pointer(&now)))
	frequency.Call(uintptr(unsafe.Pointer(&hz)))
	return float64(now) / float64(hz)
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func packetsOf(path string) [][]byte {
	data, err := os.ReadFile(path)
	check(err)
	var packets [][]byte
	for at := 0; at+2 <= len(data); {
		size := int(binary.LittleEndian.Uint16(data[at:]))
		packets = append(packets, data[at+2:at+2+size])
		at += 2 + size
	}
	return packets
}

func newDecoder() *opus.Decoder {
	decoder, err := opus.NewDecoderWithOutput(16000, 1)
	check(err)
	return &decoder
}

// pass decodes packets with a fresh decoder into out, and returns the time and the number of samples.
func pass(packets [][]byte, out []float32) (float64, int) {
	decoder := newDecoder()
	made := 0
	began := seconds()
	for _, packet := range packets {
		n, err := decoder.DecodeToFloat32(packet, out[made:made+320])
		check(err)
		made += n
	}
	return seconds() - began, made
}

func main() {
	args := os.Args[1:]
	if args[0] == "hold" {
		count, err := strconv.Atoi(args[1])
		check(err)
		packets := packetsOf(args[2])
		out := make([]float32, 320)
		var held []*opus.Decoder
		for range count {
			decoder := newDecoder()
			for _, packet := range packets[:2] {
				_, err := decoder.DecodeToFloat32(packet, out)
				check(err)
			}
			held = append(held, decoder)
		}
		fmt.Printf("{\"held\":%d}\n", len(held))
		time.Sleep(holdFor)
		return
	}
	if args[0] != "opus_decode" {
		check(fmt.Errorf("unknown work %s", args[0]))
	}
	packets := packetsOf(args[1])
	out := make([]float32, len(packets)*320)
	if len(args) > 2 {
		_, made := pass(packets, out)
		bytes := make([]byte, 0, made*4)
		for _, x := range out[:made] {
			bytes = binary.LittleEndian.AppendUint32(bytes, math.Float32bits(x))
		}
		check(os.WriteFile(args[2], bytes, 0o644))
		return
	}
	packets = packets[:min(len(packets), frames)]
	var times []float64
	made := 0
	for began := seconds(); len(times) < minRounds || seconds()-began < runFor.Seconds(); {
		spent, count := pass(packets, out)
		times = append(times, spent)
		made = count
	}
	slices.Sort(times)
	per := 1e6 / float64(len(packets))
	fmt.Printf("{\"frames\":%d,\"rounds\":%d,\"min_us\":%.4f,\"median_us\":%.4f,\"made\":%d}\n",
		len(packets), len(times), times[0]*per, times[len(times)/2]*per, made)
}
