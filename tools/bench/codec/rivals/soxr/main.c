/* libsoxr behind the command line of the other contestants. SOXR_RECIPE is hq (its default), mq or lq. */
#include <soxr.h>
#include "../harness.h"

static soxr_t new_resampler(const job *j, size_t *in) {
    const char *v = getenv("SOXR_RECIPE");
    unsigned long recipe = !v || !strcmp(v, "hq") ? SOXR_HQ : !strcmp(v, "mq") ? SOXR_MQ : SOXR_LQ;
    int down = !strcmp(j->work, "resample_down");
    soxr_error_t err;
    soxr_io_spec_t io = soxr_io_spec(SOXR_FLOAT32_I, SOXR_FLOAT32_I);
    soxr_quality_spec_t q = soxr_quality_spec(recipe, 0);
    soxr_t r = soxr_create(down ? 48000 : 16000, down ? 16000 : 48000, 1, &err, &io, &q, NULL);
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
    size_t in, made = 0;
    soxr_t r = new_resampler(j, &in);
    float *out = (float *)j->out;
    uint64_t began = now_ns();
    for (size_t i = 0; i < j->frames; i++) {
        size_t taken, given;
        if (soxr_process(r, (const float *)j->raw + i * in, in, &taken, out + made, 4096, &given) || taken != in)
            die("input was left over");
        made += given;
    }
    uint64_t spent = now_ns() - began;
    soxr_delete(r);
    j->made = made * 4;
    return spent;
}

static void rival_hold(size_t count, const job *j) { (void)count; (void)j; die("no memory trial for resamplers"); }
