// The smallest TURN server around libjuice. violet (github.com/paullouisageneau/violet) is such a
// program too, but it uses POSIX calls that Windows lacks.
#include <juice/juice.h>

#include <stdio.h>
#include <stdlib.h>
#include <windows.h>

int main(int argc, char **argv) {
	if (argc < 2) {
		fprintf(stderr, "usage: %s PORT\n", argv[0]);
		return 2;
	}

	juice_server_credentials_t user = {.username = "user", .password = "pass"};
	juice_server_config_t config = {
	    .credentials = &user,
	    .credentials_count = 1,
	    // The default is 1000. libjuice looks at every slot on every wake-up, so no larger.
	    .max_allocations = 2000,
	    .bind_address = "127.0.0.1",
	    .external_address = "127.0.0.1",
	    .port = (uint16_t)atoi(argv[1]),
	    .realm = "bench",
	};

	juice_set_log_level(JUICE_LOG_LEVEL_NONE);
	if (!juice_server_create(&config)) {
		fprintf(stderr, "cannot start the server\n");
		return 1;
	}
	Sleep(INFINITE);
	return 0;
}
