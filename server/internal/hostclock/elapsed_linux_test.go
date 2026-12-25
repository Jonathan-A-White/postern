package hostclock

import (
	"os"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// fakeKernel stands in for the kernel: CLOCK_MONOTONIC (1) counts the time
// awake, CLOCK_BOOTTIME (7) the time asleep too. No real suspend.
func fakeKernel(t *testing.T) (sleep func(time.Duration)) {
	t.Helper()
	awake, asleep := time.Hour, time.Duration(0)
	real := ClockGettime
	t.Cleanup(func() { ClockGettime = real })
	ClockGettime = func(id uintptr) (time.Duration, error) {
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

func TestElapsedAndUnsteppedCountTheTimeAsleep(t *testing.T) {
	sleep := fakeKernel(t)
	before, now := Elapsed(), Unstepped(time.Now)
	start := now()

	sleep(3 * time.Hour)

	if got := Elapsed() - before; got != 3*time.Hour {
		t.Fatalf("Elapsed counted %v of 3 hours asleep", got)
	}
	if got := now().Sub(start); got != 3*time.Hour {
		t.Fatalf("Unstepped counted %v of 3 hours asleep", got)
	}
}

func TestElapsedIsTheClockProcUptimeReads(t *testing.T) {
	raw, err := os.ReadFile("/proc/uptime")
	if err != nil {
		t.Skipf("no /proc/uptime: %v", err)
	}
	seconds, err := strconv.ParseFloat(strings.Fields(string(raw))[0], 64)
	if err != nil {
		t.Fatal(err)
	}
	up := time.Duration(seconds * float64(time.Second))
	if got := Elapsed(); got < up-time.Second || got > up+time.Minute {
		t.Fatalf("Elapsed() = %v, /proc/uptime = %v", got, up)
	}
}
