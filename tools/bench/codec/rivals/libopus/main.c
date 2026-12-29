/* libopus behind the command line of the other contestants. The encoder is set by OPUS_APP (celt, the default,
 * or voip), OPUS_COMPLEXITY (10) and OPUS_BITRATE (32000). Always constant bit rate, 16 kHz mono, 20 ms. */
#include <opus.h>
#include "../harness.h"

static const uint8_t **packets;
static size_t *sizes, packet_count;

static void read_packets(const job *j) {
    if (packets) return;
    packets = malloc(sizeof *packets * (j->len / 2 + 1));
    sizes = malloc(sizeof *sizes * (j->len / 2 + 1));
    for (size_t at = 0; at + 2 <= j->len;) {
        size_t size = j->raw[at] | (size_t)j->raw[at + 1] << 8;
        packets[packet_count] = j->raw + at + 2;
        sizes[packet_count++] = size;
        at += 2 + size;
    }
}

static int setting(const char *name, int otherwise) {
    const char *v = getenv(name);
    return v ? atoi(v) : otherwise;
}

static OpusEncoder *new_encoder(void) {
    const char *app = getenv("OPUS_APP");
    int err;
    OpusEncoder *e = opus_encoder_create(16000, 1,
        app && !strcmp(app, "voip") ? OPUS_APPLICATION_VOIP : OPUS_APPLICATION_RESTRICTED_LOWDELAY, &err);
    if (err) die("cannot make an encoder");
    opus_encoder_ctl(e, OPUS_SET_BITRATE(setting("OPUS_BITRATE", 32000)));
    opus_encoder_ctl(e, OPUS_SET_VBR(0));
    opus_encoder_ctl(e, OPUS_SET_COMPLEXITY(setting("OPUS_COMPLEXITY", 10)));
    return e;
}

static OpusDecoder *new_decoder(void) {
    int err;
    OpusDecoder *d = opus_decoder_create(16000, 1, &err);
    if (err) die("cannot make a decoder");
    return d;
}

static size_t rival_frames(const job *j) {
    if (!strcmp(j->work, "opus_encode")) return j->len / 1280;
    if (strcmp(j->work, "opus_decode")) return 0;
    read_packets(j);
    return packet_count;
}

static uint64_t rival_pass(job *j) {
    uint64_t spent;
    j->made = 0;
    if (!strcmp(j->work, "opus_decode")) {
        OpusDecoder *d = new_decoder();
        float *out = (float *)j->out;
        uint64_t began = now_ns();
        for (size_t i = 0; i < j->frames; i++) {
            int n = opus_decode_float(d, packets[i], (opus_int32)sizes[i], out + j->made / 4, 320, 0);
            if (n < 0) die("a packet was refused");
            j->made += (size_t)n * 4;
        }
        spent = now_ns() - began;
        opus_decoder_destroy(d);
    } else {
        OpusEncoder *e = new_encoder();
        uint64_t began = now_ns();
        for (size_t i = 0; i < j->frames; i++) {
            int n = opus_encode_float(e, (const float *)j->raw + i * 320, 320, j->out + j->made + 2, 1275);
            if (n < 0) die("a frame was refused");
            j->out[j->made] = (uint8_t)n;
            j->out[j->made + 1] = (uint8_t)(n >> 8);
            j->made += (size_t)n + 2;
        }
        spent = now_ns() - began;
        opus_encoder_destroy(e);
    }
    return spent;
}

static void rival_hold(size_t count, const job *j) {
    uint8_t packet[1275];
    float samples[320];
    for (size_t c = 0; c < count; c++) {
        OpusDecoder *d = new_decoder();
        OpusEncoder *e = new_encoder();
        for (int frame = 0; frame < 2; frame++) {
            int n = opus_encode_float(e, (const float *)j->raw + frame * 320, 320, packet, sizeof packet);
            if (n < 0 || opus_decode_float(d, packet, n, samples, 320, 0) != 320) die("a frame was refused");
        }
    }
}
