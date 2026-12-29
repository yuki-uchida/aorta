// A WebRTC echo on libdatachannel: "echo PORT" answers one SDP offer per HTTP
// request and sends audio packets and data channel messages back. All calls
// share UDP port PORT through the library's ICE UDP multiplexing.
#include <rtc/rtc.hpp>

#include <winsock2.h>
#include <ws2tcpip.h>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <future>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace {

constexpr size_t MaxCalls = 4096;
constexpr size_t MaxPerCall = 16; // tracks and data channels
constexpr int RequestLimit = 16384;
constexpr uint32_t EchoSsrc = 42;

struct Call {
	std::shared_ptr<rtc::PeerConnection> connection;
	std::vector<std::shared_ptr<rtc::Track>> tracks;
	std::vector<std::shared_ptr<rtc::DataChannel>> channels;
};

std::mutex mutex;
std::condition_variable ended;
std::unordered_map<uint64_t, std::unique_ptr<Call>> calls;
std::vector<uint64_t> endedCalls;

void end(uint64_t id) {
	std::lock_guard lock(mutex);
	endedCalls.push_back(id);
	ended.notify_one();
}

// A call cannot be destroyed from one of its own callbacks, so one thread does it.
void reap() {
	for (;;) {
		std::unique_ptr<Call> call;
		{
			std::unique_lock lock(mutex);
			ended.wait(lock, [] { return !endedCalls.empty(); });
			auto it = calls.find(endedCalls.back());
			endedCalls.pop_back();
			if (it == calls.end())
				continue;
			call = std::move(it->second);
			calls.erase(it);
		}
		call->connection->resetCallbacks();
		for (auto &track : call->tracks)
			track->resetCallbacks();
		for (auto &channel : call->channels)
			channel->resetCallbacks();
		call->connection->close();
	}
}

void echoTrack(Call &call, std::shared_ptr<rtc::Track> track) {
	auto media = track->description();
	media.addSSRC(EchoSsrc, "echo");
	track->setDescription(std::move(media));
	track->onMessage(
	    [sink = track.get()](rtc::binary packet) {
		    // RTCP shares the channel: its packet types read as 64 to 95 here.
		    if (packet.size() < sizeof(rtc::RtpHeader))
			    return;
		    auto *header = reinterpret_cast<rtc::RtpHeader *>(packet.data());
		    if (header->payloadType() >= 64 && header->payloadType() < 96)
			    return;
		    header->setSsrc(EchoSsrc);
		    sink->send(std::move(packet));
	    },
	    nullptr);
	call.tracks.push_back(std::move(track));
}

void echoChannel(Call &call, std::shared_ptr<rtc::DataChannel> channel) {
	channel->onMessage([sink = channel.get()](rtc::message_variant message) {
		sink->send(std::move(message));
	});
	call.channels.push_back(std::move(channel));
}

// Returns the answer, or nothing if the call cannot be made.
std::string answer(const std::string &offer, uint16_t port) {
	static uint64_t lastId = 0;

	rtc::Configuration config;
	config.bindAddress = "127.0.0.1";
	config.enableIceUdpMux = true;
	config.portRangeBegin = port;
	config.portRangeEnd = port;

	auto owned = std::make_unique<Call>();
	Call *call = owned.get();
	call->connection = std::make_shared<rtc::PeerConnection>(config);
	auto connection = call->connection;
	uint64_t id = ++lastId;
	{
		std::lock_guard lock(mutex);
		if (calls.size() >= MaxCalls)
			return {};
		calls.emplace(id, std::move(owned));
	}

	auto gathered = std::make_shared<std::promise<void>>();
	try {
		connection->onStateChange([id](rtc::PeerConnection::State state) {
			if (state == rtc::PeerConnection::State::Disconnected ||
			    state == rtc::PeerConnection::State::Failed ||
			    state == rtc::PeerConnection::State::Closed)
				end(id);
		});
		connection->onGatheringStateChange([gathered](rtc::PeerConnection::GatheringState state) {
			if (state == rtc::PeerConnection::GatheringState::Complete)
				gathered->set_value();
		});
		connection->onTrack([call](std::shared_ptr<rtc::Track> track) {
			if (call->tracks.size() < MaxPerCall)
				echoTrack(*call, std::move(track));
		});
		connection->onDataChannel([call](std::shared_ptr<rtc::DataChannel> channel) {
			if (call->channels.size() < MaxPerCall)
				echoChannel(*call, std::move(channel));
		});

		// Creates the answer and starts gathering.
		connection->setRemoteDescription(rtc::Description(offer, "offer"));
		if (gathered->get_future().wait_for(std::chrono::seconds(5)) == std::future_status::ready)
			if (auto local = connection->localDescription())
				return local->generateSdp();
	} catch (const std::exception &) {
		// A bad offer ends the call below.
	}
	end(id);
	return {};
}

// Reads one request and returns its body, or nothing.
std::string readBody(SOCKET client) {
	char request[RequestLimit];
	int size = 0;
	for (;;) {
		int got = recv(client, request + size, RequestLimit - 1 - size, 0);
		if (got <= 0)
			return {};
		size += got;
		request[size] = '\0';
		const char *body = strstr(request, "\r\n\r\n");
		if (!body)
			continue;
		body += 4;
		const char *header = request;
		while (header < body && _strnicmp(header, "Content-Length:", 15) != 0)
			header = strstr(header, "\r\n") + 2;
		if (header >= body)
			return {};
		int length = atoi(header + 15);
		if (length > 0 && request + size - body >= length)
			return std::string(body, length);
	}
}

void serve(SOCKET client, uint16_t port) {
	std::string offer = readBody(client);
	if (offer.empty())
		return;
	std::string sdp = answer(offer, port);
	std::string response =
	    sdp.empty() ? "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n"
	                  "Connection: close\r\n\r\n"
	                : "HTTP/1.1 201 Created\r\nContent-Type: application/sdp\r\nContent-Length: " +
	                      std::to_string(sdp.size()) + "\r\nConnection: close\r\n\r\n" + sdp;
	send(client, response.data(), static_cast<int>(response.size()), 0);
}

} // namespace

int main(int argc, char **argv) {
	if (argc != 2)
		return 2;
	auto port = static_cast<uint16_t>(atoi(argv[1]));
	WSADATA data;
	if (WSAStartup(MAKEWORD(2, 2), &data) != 0)
		return 1;
	rtc::Preload();

	SOCKET listener = socket(AF_INET, SOCK_STREAM, 0);
	sockaddr_in address = {};
	address.sin_family = AF_INET;
	address.sin_port = htons(port);
	address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	if (bind(listener, reinterpret_cast<sockaddr *>(&address), sizeof(address)) != 0 ||
	    listen(listener, SOMAXCONN) != 0)
		return 1;

	std::thread(reap).detach();
	for (;;) {
		SOCKET client = accept(listener, nullptr, nullptr);
		if (client == INVALID_SOCKET)
			continue;
		serve(client, port);
		closesocket(client);
	}
}
