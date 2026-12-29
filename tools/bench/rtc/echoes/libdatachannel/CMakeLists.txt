cmake_minimum_required(VERSION 3.21)
project(echo C CXX)

# libdatachannel's sources, fetched by build.sh.
set(DATACHANNEL_SOURCE "" CACHE PATH "libdatachannel source tree")

set(NO_WEBSOCKET ON CACHE BOOL "" FORCE)
set(NO_EXAMPLES ON CACHE BOOL "" FORCE)
set(NO_TESTS ON CACHE BOOL "" FORCE)
add_subdirectory(${DATACHANNEL_SOURCE} libdatachannel EXCLUDE_FROM_ALL)

add_executable(echo echo.cpp)
target_compile_features(echo PRIVATE cxx_std_17)
target_link_libraries(echo PRIVATE LibDataChannel::LibDataChannelStatic ws2_32)
