# QNX-BrakeLink Dual-Target Makefile (QNX Neutrino 8.0 aarch64/x86_64 + Portable Host)
# Usage:
#   make qnx-aarch64   (requires QNX SDP 8.0 environment: source qnxsdp-env.sh)
#   make qnx-x86_64    (requires QNX SDP 8.0 environment: source qnxsdp-env.sh)
#   make host-test     (Linux/macOS GCC/Clang; on Windows MSVC use tests/verify.mjs)

CC_QNX_ARM64  := ntoaarch64-gcc
CC_QNX_X86_64 := ntox86_64-gcc
CC_HOST       := gcc

CFLAGS_STRICT := -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -Iinclude
LDFLAGS_QNX   := -lham -lsecpol

CORE_SRCS     := src/brakelink_tmr.c src/brakelink_canfd.c
HOST_SRCS     := $(CORE_SRCS) src/brakelink_host_cli.c

.PHONY: all qnx-aarch64 qnx-x86_64 host-test secpol ifs-aarch64 ifs-x86_64 clean

all: host-test

qnx-aarch64:
	@mkdir -p build/aarch64
	$(CC_QNX_ARM64) $(CFLAGS_STRICT) -DBRAKELINK_QNX_MAIN $(CORE_SRCS) -o build/aarch64/brakelink_voter $(LDFLAGS_QNX)
	@echo "[QNX-BrakeLink] Built QNX 8.0 aarch64le target: build/aarch64/brakelink_voter"

qnx-x86_64:
	@mkdir -p build/x86_64
	$(CC_QNX_X86_64) $(CFLAGS_STRICT) -DBRAKELINK_QNX_MAIN $(CORE_SRCS) -o build/x86_64/brakelink_voter $(LDFLAGS_QNX)
	@echo "[QNX-BrakeLink] Built QNX 8.0 x86_64 target: build/x86_64/brakelink_voter"

secpol:
	secpolcompile -o policy/brakelink_asild.bin policy/brakelink_asild.secpol

ifs-aarch64: qnx-aarch64 secpol
	mkifs -v ifs/brakelink_ecu_aarch64.build build/aarch64/brakelink_ecu_aarch64.ifs

ifs-x86_64: qnx-x86_64 secpol
	mkifs -v ifs/brakelink_ecu_x86_64.build build/x86_64/brakelink_ecu_x86_64.ifs

host-test:
	@mkdir -p build/host
	$(CC_HOST) $(CFLAGS_STRICT) $(HOST_SRCS) -o build/host/brakelink_host_cli
	./build/host/brakelink_host_cli --self-test

clean:
	rm -rf build policy/brakelink_asild.bin
