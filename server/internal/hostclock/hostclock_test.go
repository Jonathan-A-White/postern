package hostclock

import (
	"testing"
	"time"
)

func TestUnsteppedReadsTheWallClockOnce(t *testing.T) {
	wall := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	start := wall
	now := Unstepped(func() time.Time { return wall })

	for _, step := range []time.Duration{-time.Hour, 3 * time.Hour} {
		wall = wall.Add(step)
		if got := now().Sub(start); got < 0 || got > time.Minute {
			t.Fatalf("after a wall step of %v the clock moved %v, want it unmoved", step, got)
		}
	}
}
