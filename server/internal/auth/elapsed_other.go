//go:build !linux

package auth

import "time"

var processStart = time.Now()

// hostElapsed is how long this process has run by the monotonic clock. Only the
// difference of two readings means anything.
func hostElapsed() time.Duration { return time.Since(processStart) }
