/* spandsp's G.722 at 64 kbit/s behind the command line of the other contestants. It takes and gives 16 bit
 * samples, its own format; turning our f32 input into them is not timed. */
#include <math.h>
#include <stdint.h>
#include <spandsp/telephony.h>
#include <spandsp/g722.h>
#include "../harness.h"

static int16_t *pcm;

static size_t rival_frames(const job *j) {
    if (!strcmp(j->work, "g722_decode")) return j->len / 160;
    if (strcmp(j->work, "g722_encode")) return 0;
    if (!pcm) {
        const float *in = (const float *)j->raw;
        pcm = malloc(j->len / 2);
        for (size_t i = 0; i < j->len / 4; i++) {
            long v = lrintf(in[i] * 32768.0f);
            pcm[i] = (int16_t)(v > 32767 ? 32767 : v < -32768 ? -32768 : v);
        }
    }
    return j->len / 1280;
}

static uint64_t rival_pass(job *j) {
    uint64_t spent;
    if (!strcmp(j->work, "g722_decode")) {
        static int16_t *decoded;
        if (!decoded) decoded = malloc(j->frames * 320 * sizeof *decoded);
        g722_decode_state_t *d = g722_decode_init(NULL, 64000, 0);
        size_t made = 0;
        uint64_t began = now_ns();
        for (size_t i = 0; i < j->frames; i++) made += g722_decode(d, decoded + made, j->raw + i * 160, 160);
        spent = now_ns() - began;
        g722_decode_free(d);
        for (size_t i = 0; i < made; i++) ((float *)j->out)[i] = decoded[i] / 32768.0f;
        j->made = made * 4;
    } else {
        g722_encode_state_t *e = g722_encode_init(NULL, 64000, 0);
        size_t made = 0;
        uint64_t began = now_ns();
        for (size_t i = 0; i < j->frames; i++) made += g722_encode(e, j->out + made, pcm + i * 320, 320);
        spent = now_ns() - began;
        g722_encode_free(e);
        j->made = made;
    }
    return spent;
}

static void rival_hold(size_t count, const job *j) {
    static int16_t silence[320], out[320];
    uint8_t bytes[160];
    (void)j;
    for (size_t c = 0; c < count; c++) {
        g722_encode_state_t *e = g722_encode_init(NULL, 64000, 0);
        g722_decode_state_t *d = g722_decode_init(NULL, 64000, 0);
        g722_encode(e, bytes, silence, 320);
        g722_decode(d, out, bytes, 160);
    }
}
