/* What the C rivals share: the command line and the timing of `own/main.blood`.
 *
 *   NAME WORK INPUT [OUTPUT]     NAME hold COUNT INPUT
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>

#define FRAMES 250
#define MIN_ROUNDS 30
#define RUN_NS 1500000000ull
#define HOLD_MS 4000

typedef struct {
    const char *work;
    const uint8_t *raw; /* the input file */
    size_t len;
    size_t frames;      /* pieces of 20 ms to do in one pass */
    uint8_t *out;       /* what the pass made: packets, bytes or f32 samples */
    size_t made;        /* bytes of `out` that are filled */
} job;

/* The rival says these. */
static size_t rival_frames(const job *j);            /* how many pieces the input holds, 0 for unknown work */
static uint64_t rival_pass(job *j);                  /* one pass with a fresh codec; returns its time */
static void rival_hold(size_t count, const job *j);  /* makes `count` codecs, lets each work, keeps them */

static uint64_t now_ns(void) {
    static LARGE_INTEGER hz;
    LARGE_INTEGER t;
    if (!hz.QuadPart) QueryPerformanceFrequency(&hz);
    QueryPerformanceCounter(&t);
    return (uint64_t)((double)t.QuadPart * 1e9 / (double)hz.QuadPart);
}

static void die(const char *why) {
    fprintf(stderr, "%s\n", why);
    exit(1);
}

static uint8_t *read_file(const char *path, size_t *len) {
    FILE *f = fopen(path, "rb");
    if (!f) die("cannot read the input");
    fseek(f, 0, SEEK_END);
    *len = (size_t)ftell(f);
    fseek(f, 0, SEEK_SET);
    uint8_t *data = malloc(*len ? *len : 1);
    if (fread(data, 1, *len, f) != *len) die("cannot read the input");
    fclose(f);
    return data;
}

static int by_value(const void *a, const void *b) {
    uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
    return x < y ? -1 : x > y;
}

static int samples_out(const job *j) {
    return strcmp(j->work, "opus_encode") && strcmp(j->work, "g722_encode");
}

static void say(const job *j) {
    static uint64_t times[1 << 20];
    size_t rounds = 0;
    uint64_t began = now_ns();
    while (rounds < 1 << 20 && (rounds < MIN_ROUNDS || now_ns() - began < RUN_NS))
        times[rounds++] = rival_pass((job *)j);
    qsort(times, rounds, sizeof times[0], by_value);
    double per = (double)j->frames * 1000.0;
    printf("{\"frames\":%zu,\"rounds\":%zu,\"min_us\":%.4f,\"median_us\":%.4f,\"made\":%zu}\n", j->frames, rounds,
           (double)times[0] / per, (double)times[rounds / 2] / per, samples_out(j) ? j->made / 4 : j->made);
}

int main(int argc, char **argv) {
    job j = {0};
    if (argc < 3) die("NAME WORK INPUT [OUTPUT]");
    int held = !strcmp(argv[1], "hold");
    if (held && argc < 4) die("NAME hold COUNT INPUT");
    j.work = argv[1];
    j.raw = read_file(argv[held ? 3 : 2], &j.len);
    j.out = malloc(64 * 1024 * 1024);
    if (held) {
        size_t count = strtoull(argv[2], NULL, 10);
        rival_hold(count, &j);
        printf("{\"held\":%zu}\n", count * 2);
        fflush(stdout);
        Sleep(HOLD_MS);
        return 0;
    }
    j.frames = rival_frames(&j);
    if (!j.frames) die("unknown work");
    if (argc > 3) {
        rival_pass(&j);
        FILE *f = fopen(argv[3], "wb");
        if (!f || fwrite(j.out, 1, j.made, f) != j.made) die("cannot write the output");
        fclose(f);
        return 0;
    }
    if (j.frames > FRAMES) j.frames = FRAMES;
    say(&j);
    return 0;
}
