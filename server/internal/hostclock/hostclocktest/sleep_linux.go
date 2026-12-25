// Package hostclocktest lets a test put the host to sleep without suspending
// it: it stands in for the kernel's clocks under hostclock.
package hostclocktest

import (
	"syscall"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/hostclock"
)

// Kernel stands in for the kernel for the life of the test and returns what
// puts the host to sleep for d: CLOCK_MONOTONIC (1), which Go's own clock
// counts, does not move, and CLOCK_BOOTTIME (7) counts d. Call it before
// building whatever reads hostclock. Not for parallel tests.
func Kernel(t testing.TB) (sleep func(d time.Duration)) {
	t.Helper()
	awake, asleep := time.Hour, time.Duration(0)
	real := hostclock.ClockGettime
	t.Cleanup(func() { hostclock.ClockGettime = real })
	hostclock.ClockGettime = func(id uintptr) (time.Duration, error) {
		switch id {
		case 1:
			return awake, nil
		case 7:
			return awake + asleep, nil
		}
		return 0, syscall.EINVAL
	}
	return func(d time.Duration) { asleep += d }
}
