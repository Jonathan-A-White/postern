package auth

import (
	"fmt"
	"syscall"
	"time"
	"unsafe"
)

// clockBoottime is Linux's CLOCK_BOOTTIME: the monotonic clock plus the time
// the host was suspended. No step of the wall clock moves it. The syscall
// package names no clock ids.
const clockBoottime = 7

// clockGettime reads the kernel's clock id. A variable so a test can stand in a
// host that slept.
var clockGettime = func(id uintptr) (time.Duration, error) {
	var ts syscall.Timespec
	if _, _, errno := syscall.Syscall(syscall.SYS_CLOCK_GETTIME, id, uintptr(unsafe.Pointer(&ts)), 0); errno != 0 {
		return 0, errno
	}
	return time.Duration(ts.Nano()), nil
}

// hostElapsed is how long the host has been up, asleep or awake. Only the
// difference of two readings means anything.
func hostElapsed() time.Duration {
	d, err := clockGettime(clockBoottime)
	if err != nil {
		panic(fmt.Sprintf("reading CLOCK_BOOTTIME: %v", err))
	}
	return d
}
