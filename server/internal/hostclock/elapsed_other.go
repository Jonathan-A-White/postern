//go:build !linux

package hostclock

import "time"

var processStart = time.Now()

// Elapsed is how long this process has run by the monotonic clock. Only the
// difference of two readings means anything.
func Elapsed() time.Duration { return time.Since(processStart) }
