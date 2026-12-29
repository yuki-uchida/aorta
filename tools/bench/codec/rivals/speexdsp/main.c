/* The speexdsp resampler behind the command line of the other contestants. SPEEX_QUALITY is 0 to 10 (4, its
 * default for general use; 3 is its choice for VoIP). */
#include <speex_resampler.h>
#include "../harness.h"

static SpeexResamplerState *new_resampler(const job *j, int *in) {
    const char *v = getenv("SPEEX_QUALITY");
    int down = !strcmp(j->work, "resample_down"), err;
    SpeexResamplerState *r = speex_resampler_init(1, down ? 48000 : 16000, down ? 16000 : 48000,
                                                  v ? atoi(v) : SPEEX_RESAMPLER_QUALITY_DEFAULT, &err);
    if (err) die("cannot make a resampler");
    *in = down ? 960 : 320;
    return r;
}

static size_t rival_frames(const job *j) {
    if (!strcmp(j->work, "resample_down")) return j->len / 3840;
    if (!strcmp(j->work, "resample_up")) return j->len / 1280;
    return 0;
}

static uint64_t rival_pass(job *j) {
    int in;
    SpeexResamplerState *r = new_resampler(j, &in);
    float *out = (float *)j->out;
    size_t made = 0;
    uint64_t began = now_ns();
    for (size_t i = 0; i < j->frames; i++) {
        spx_uint32_t taken = (spx_uint32_t)in, given = 2048;
        speex_resampler_process_float(r, 0, (const float *)j->raw + i * in, &taken, out + made, &given);
        if (taken != (spx_uint32_t)in) die("input was left over");
        made += given;
    }
    uint64_t spent = now_ns() - began;
    speex_resampler_destroy(r);
    j->made = made * 4;
    return spent;
}

static void rival_hold(size_t count, const job *j) { (void)count; (void)j; die("no memory trial for resamplers"); }
