/* One interface, the loopback address. It does not carry IFF_LOOPBACK, or
   libpeer would skip it and offer no candidate. */
#ifndef SHIM_IFADDRS_H
#define SHIM_IFADDRS_H
#include <stddef.h>
#include "net/if.h"
#include "net_win.h"

struct ifaddrs {
  struct ifaddrs* ifa_next;
  char* ifa_name;
  unsigned int ifa_flags;
  struct sockaddr* ifa_addr;
};

static inline int getifaddrs(struct ifaddrs** list) {
  static struct sockaddr_in loopback = {.sin_family = AF_INET};
  static struct ifaddrs entry = {NULL, "lo", IFF_UP | IFF_RUNNING, (struct sockaddr*)&loopback};
  loopback.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  *list = &entry;
  return 0;
}

static inline void freeifaddrs(struct ifaddrs* list) { (void)list; }
#endif
