cmake_minimum_required(VERSION 3.20)

project(midscene_rdp_helper LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(RDP_HELPER_OUTPUT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../bin/${CMAKE_SYSTEM_NAME}" CACHE PATH "Output directory for the built RDP helper")
set(RDP_HELPER_OUTPUT_NAME "rdp-helper" CACHE STRING "Output name for the built RDP helper")

find_package(Threads REQUIRED)

if(WIN32)
  find_path(FREERDP_INCLUDE_DIR NAMES freerdp/freerdp.h)
  find_path(WINPR_INCLUDE_DIR NAMES winpr/wlog.h)
  find_library(FREERDP_LIBRARY NAMES freerdp3 freerdp)
  find_library(FREERDP_CLIENT_LIBRARY NAMES freerdp-client3 freerdp-client)
  find_library(WINPR_LIBRARY NAMES winpr3 winpr)

  if(NOT FREERDP_INCLUDE_DIR OR NOT WINPR_INCLUDE_DIR OR NOT FREERDP_LIBRARY OR NOT FREERDP_CLIENT_LIBRARY OR NOT WINPR_LIBRARY)
    message(FATAL_ERROR "FreeRDP headers and libraries are required. Set FREERDP_INCLUDE_DIR, WINPR_INCLUDE_DIR, FREERDP_LIBRARY, FREERDP_CLIENT_LIBRARY, and WINPR_LIBRARY if CMake cannot find them automatically.")
  endif()

  set(FREERDP_INCLUDE_DIRS ${FREERDP_INCLUDE_DIR} ${WINPR_INCLUDE_DIR})
  set(FREERDP_LIBRARIES ${FREERDP_CLIENT_LIBRARY} ${FREERDP_LIBRARY} ${WINPR_LIBRARY})
elseif(APPLE AND DEFINED ENV{MIDSCENE_FREERDP_PREFIX})
  # Each Studio build installs fresh static targets. Never reuse a cached
  # package location or fall back to a system FreeRDP installation.
  foreach(package IN ITEMS WinPR FreeRDP)
    unset(${package}_DIR CACHE)
    find_package(${package} 3 CONFIG REQUIRED
      PATHS "$ENV{MIDSCENE_FREERDP_PREFIX}" NO_DEFAULT_PATH)
  endforeach()
  set(FREERDP_LIBRARIES freerdp winpr)
else()
  find_package(PkgConfig REQUIRED)
  # winpr3 is listed in Requires.private of freerdp3.pc, so on linux with
  # the default --as-needed linker behavior pkg-config won't emit -lwinpr3
  # unless we ask for it explicitly. session.cpp directly references WinPR
  # symbols (e.g. WaitForMultipleObjects), so request it as a public dep.
  pkg_check_modules(FREERDP REQUIRED IMPORTED_TARGET freerdp3 freerdp-client3 winpr3)
  set(FREERDP_INCLUDE_DIRS "")
  set(FREERDP_LIBRARIES PkgConfig::FREERDP)
endif()

add_executable(
  rdp-helper
  src/json.cpp
  src/main.cpp
  src/png.cpp
  src/protocol.cpp
  src/session.cpp
)

target_include_directories(
  rdp-helper
  PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${FREERDP_INCLUDE_DIRS}
)

target_link_libraries(
  rdp-helper
  PRIVATE
  ${FREERDP_LIBRARIES}
  Threads::Threads
)

include(CTest)

if(BUILD_TESTING)
  add_executable(
    rdp-connection-policy-test
    tests/connection_policy_test.cpp
  )

  add_executable(
    rdp-session-policy-test
    tests/session_policy_test.cpp
  )

  target_include_directories(
    rdp-connection-policy-test
    PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
  )

  target_include_directories(
    rdp-session-policy-test
    PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
  )

  add_test(
    NAME rdp-connection-policy-test
    COMMAND rdp-connection-policy-test
  )

  add_test(
    NAME rdp-session-policy-test
    COMMAND rdp-session-policy-test
  )

  add_executable(
    rdp-screenshot-test
    tests/screenshot_test.cpp
    src/png.cpp
    src/session.cpp
  )
  target_include_directories(
    rdp-screenshot-test PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${FREERDP_INCLUDE_DIRS}
  )
  target_link_libraries(
    rdp-screenshot-test PRIVATE
    ${FREERDP_LIBRARIES}
    Threads::Threads
  )
  if(APPLE)
    target_compile_definitions(rdp-screenshot-test PRIVATE _DARWIN_C_SOURCE)
  endif()
  add_test(NAME rdp-screenshot-test COMMAND rdp-screenshot-test)
  set_tests_properties(rdp-screenshot-test PROPERTIES TIMEOUT 30)
endif()

if(APPLE)
  target_compile_definitions(rdp-helper PRIVATE _DARWIN_C_SOURCE)
endif()

set_target_properties(
  rdp-helper
  PROPERTIES
  OUTPUT_NAME ${RDP_HELPER_OUTPUT_NAME}
  RUNTIME_OUTPUT_DIRECTORY ${RDP_HELPER_OUTPUT_DIR}
)
