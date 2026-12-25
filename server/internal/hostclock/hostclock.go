// Package hostclock is the clock the backend measures its in-memory ages with:
// Elapsed counts the time that passes on the host, the time it was suspended
// included (on Linux), and no step of the wall clock moves it. Go's own
// monotonic clock stops while a Linux host is suspended, so an age counted by
// it outlives its limit by the time the host was asleep.
package hostclock

import "time"

// Unstepped reads wall once and returns that time plus what Elapsed has counted
// since, so no later step of the host's wall clock, back or forward, moves it.
func Unstepped(wall func() time.Time) func() time.Time {
	start, began := wall(), Elapsed()
	return func() time.Time { return start.Add(Elapsed() - began) }
}
