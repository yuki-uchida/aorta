# vcpkg triplet: static libraries and static CRT, release only, link-time code generation, AVX2.
set(VCPKG_TARGET_ARCHITECTURE x64)
set(VCPKG_CRT_LINKAGE static)
set(VCPKG_LIBRARY_LINKAGE static)
set(VCPKG_BUILD_TYPE release)
set(VCPKG_C_FLAGS "/GL /arch:AVX2 /Gy /Gw")
set(VCPKG_CXX_FLAGS "/GL /arch:AVX2 /Gy /Gw")
set(VCPKG_LINKER_FLAGS "/LTCG")
# pthreads4w starts itself up through a pointer in .CRT$XCU that link-time code generation drops;
# coturn then hangs before it does anything.
if(PORT STREQUAL "pthreads")
  set(VCPKG_C_FLAGS "/arch:AVX2 /Gy /Gw")
  set(VCPKG_CXX_FLAGS "/arch:AVX2 /Gy /Gw")
endif()
