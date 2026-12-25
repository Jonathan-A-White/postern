package api

import (
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/hostclock/hostclocktest"
)

// mw-06ggew.88: presence's grace was counted by Go's monotonic clock, which
// stops while a Linux host is suspended, so the Mayor showed as here just after
// a wake though his stream closed long before.
func TestPresenceGraceCountsASuspend(t *testing.T) {
	sleep := hostclocktest.Kernel(t)
	p := newPresence()
	p.opened("mayor")()

	sleep(PRESENCE_GRACE - time.Second)
	if !p.here("mayor") {
		t.Fatal("a stream closed inside the grace, counting the sleep, does not count as here")
	}
	sleep(2 * time.Second)
	if p.here("mayor") {
		t.Fatal("the Mayor is here after sleeping past the grace")
	}
}
