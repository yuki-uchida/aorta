/* The BSD socket calls libpeer makes, on Winsock. */
#ifndef SHIM_NET_WIN_H
#define SHIM_NET_WIN_H
#include <winsock2.h>
#include <ws2tcpip.h>
#include <mstcpip.h>
#include <unistd.h>

#ifndef SIO_UDP_CONNRESET
#define SIO_UDP_CONNRESET _WSAIOW(IOC_VENDOR, 12)
#endif

/* Every socket is bound to the loopback address, whatever the caller asked for. */
static inline int shim_bind(int fd, const struct sockaddr* address, int length) {
  struct sockaddr_in local;
  if (address->sa_family != AF_INET) return bind(fd, address, length);
  local = *(const struct sockaddr_in*)address;
  local.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  /* Without this, an ICMP "port unreachable" makes the next recvfrom fail. */
  BOOL report = FALSE;
  DWORD returned = 0;
  WSAIoctl(fd, SIO_UDP_CONNRESET, &report, sizeof report, NULL, 0, &returned, NULL, NULL);
  return bind(fd, (const struct sockaddr*)&local, sizeof local);
}

/* libpeer puts its unused IPv6 slot, descriptor 0, into the set. Winsock
   rejects the whole select call for it. */
static inline void shim_fd_set(int fd, fd_set* set) {
  if (fd <= 0 || set->fd_count >= FD_SETSIZE) return;
  set->fd_array[set->fd_count++] = fd;
}

#define bind(fd, address, length) shim_bind(fd, address, length)
#undef FD_SET
#define FD_SET(fd, set) shim_fd_set(fd, set)
#define setsockopt(fd, level, name, value, length) \
  (setsockopt)(fd, level, name, (const char*)(value), length)
#define close(fd) closesocket(fd)
#endif
