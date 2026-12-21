package alerts

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

type clock struct{ now time.Time }

func (c *clock) Now() time.Time { return c.now }

func openStore(t *testing.T, dir string, c *clock) *Store {
	t.Helper()
	s, err := OpenStore(dir, WithClock(c.Now))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	return s
}

func newClock() *clock { return &clock{now: time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)} }

func TestAddressIsARandomTwelveCharTokenKeptPerFamily(t *testing.T) {
	s := openStore(t, t.TempDir(), newClock())
	first, err := s.Address("family-a")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^[a-z2-7]{12}$`).MatchString(first) {
		t.Fatalf("token = %q, want 12 characters of a-z and 2-7", first)
	}
	again, _ := s.Address("family-a")
	other, _ := s.Address("family-b")
	if again != first || other == first {
		t.Fatalf("a family's token = %q then %q, another's %q; want the same twice and a different one", first, again, other)
	}
	if family, ok := s.FamilyOf(first); !ok || family != "family-a" {
		t.Fatalf("FamilyOf(%q) = %q, %v", first, family, ok)
	}
	if _, ok := s.FamilyOf("nonesuchtoken"); ok {
		t.Fatal("an unknown token named a family")
	}
}

func TestAnAddedAlertIsListedForItsFamilyOnlyAndSurvivesARestart(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	s := openStore(t, dir, c)
	token, _ := s.Address("family-a")
	other, _ := s.Address("family-b")

	added, family, err := s.Add(token, Alert{Kind: KindCharge, Amount: "42.17", Merchant: "Corner Cafe", Last4: "1234", When: "2026-10-30T11:58:00Z"})
	if err != nil || family != "family-a" || added.ID == "" || added.Seq == 0 {
		t.Fatalf("Add = %+v, %q, %v", added, family, err)
	}
	if _, _, err := s.Add(other, Alert{Kind: KindUnread, Subject: "Hello"}); err != nil {
		t.Fatal(err)
	}

	got := s.List("family-a", 0)
	if len(got) != 1 || got[0] != added {
		t.Fatalf("family-a list = %+v, want %+v", got, added)
	}
	if s.List("family-a", added.Seq) != nil && len(s.List("family-a", added.Seq)) != 0 {
		t.Fatal("since=seq listed the alert at that seq again")
	}

	reopened := openStore(t, dir, c)
	if got := reopened.List("family-a", 0); len(got) != 1 || got[0] != added {
		t.Fatalf("after a restart: %+v", got)
	}
	if again, _ := reopened.Address("family-a"); again != token {
		t.Fatalf("after a restart the token is %q, want %q", again, token)
	}
}

func TestAddRefusesAnUnknownTokenAndAnAlertThatIsNotParsedFacts(t *testing.T) {
	s := openStore(t, t.TempDir(), newClock())
	token, _ := s.Address("family-a")

	if _, _, err := s.Add("nonesuchtoken", Alert{Kind: KindCharge}); !errors.Is(err, ErrUnknownToken) {
		t.Fatalf("unknown token: %v, want ErrUnknownToken", err)
	}
	for name, a := range map[string]Alert{
		"no kind":        {},
		"a made-up kind": {Kind: "newsletter"},
		"a bad when":     {Kind: KindCharge, When: "yesterday"},
		"a mail body":    {Kind: KindUnread, Subject: strings.Repeat("x", MaxFieldRunes+1)},
		"a long last4":   {Kind: KindCharge, Last4: "12345"},
		"a long memo":    {Kind: KindZelleSent, Memo: strings.Repeat("x", MaxFieldRunes+1)},
		"a long link":    {Kind: KindForwardConfirm, Link: "https://mail.google.com/mail/vf-" + strings.Repeat("a", MaxLinkRunes)},
		"another host":   {Kind: KindForwardConfirm, Link: "https://evil.example/mail/vf-%5BX%5D--y"},
		"a cancel link":  {Kind: KindForwardConfirm, Link: "https://mail.google.com/mail/uf-%5BX%5D--y"},
		// Postern no longer takes Subsplash's sermon notes (mw-qtu3zvz.318)
		"a sermon-notes alert": {Kind: KindSermonNotes, Title: "The Day of the Lord", Reference: "2 Peter 3:10-18"},
		"a posted title":       {Kind: KindUnread, Subject: "x", Title: "The Day of the Lord"},
		"a posted reference":   {Kind: KindUnread, Subject: "x", Reference: "2 Peter 3:10-18"},
		"a posted sha256":      {Kind: KindUnread, Subject: "x", NotesSHA256: sha256Hex([]byte("x"))},
		"a posted size":        {Kind: KindUnread, Subject: "x", NotesSize: 10},
	} {
		var invalid *InvalidError
		if _, _, err := s.Add(token, a); !errors.As(err, &invalid) {
			t.Fatalf("%s: %v, want an InvalidError", name, err)
		}
	}
	if got := s.List("family-a", 0); len(got) != 0 {
		t.Fatalf("a refused alert was kept: %+v", got)
	}
}

func TestClaimDeletesTheAlertForTheFamilyAndOnlyTheFamily(t *testing.T) {
	s := openStore(t, t.TempDir(), newClock())
	token, _ := s.Address("family-a")
	s.Address("family-b")
	added, _, _ := s.Add(token, Alert{Kind: KindAmazon, Merchant: "Amazon"})

	if found, _ := s.Claim("family-b", added.ID); found {
		t.Fatal("another family claimed the alert")
	}
	if found, err := s.Claim("family-a", added.ID); !found || err != nil {
		t.Fatalf("the family could not claim its alert: %v, %v", found, err)
	}
	if got := s.List("family-a", 0); len(got) != 0 {
		t.Fatalf("a claimed alert is still listed: %+v", got)
	}
	if found, _ := s.Claim("family-a", added.ID); found {
		t.Fatal("a claimed alert was claimed twice")
	}
}

func TestSweepDropsAlertsOlderThanThirtyDays(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	s := openStore(t, dir, c)
	token, _ := s.Address("family-a")
	old, _, _ := s.Add(token, Alert{Kind: KindCharge, Amount: "1.00", Merchant: "Old"})

	c.now = c.now.Add(29 * 24 * time.Hour)
	fresh, _, _ := s.Add(token, Alert{Kind: KindCharge, Amount: "2.00", Merchant: "Fresh"})
	if n, err := s.Sweep(); err != nil || n != 0 {
		t.Fatalf("at 29 days Sweep = %d, %v, want nothing dropped", n, err)
	}

	c.now = c.now.Add(2 * 24 * time.Hour) // old is now 31 days old, fresh 2
	if n, err := s.Sweep(); err != nil || n != 1 {
		t.Fatalf("at 31 days Sweep = %d, %v, want the old alert dropped", n, err)
	}
	got := s.List("family-a", 0)
	if len(got) != 1 || got[0].ID != fresh.ID || got[0].ID == old.ID {
		t.Fatalf("after the sweep: %+v, want only the fresh alert", got)
	}
	if reopened := openStore(t, dir, c); len(reopened.List("family-a", 0)) != 1 {
		t.Fatal("the sweep was not written to disk")
	}
	// the family keeps its address after its alerts are gone
	if again, _ := s.Address("family-a"); again != token {
		t.Fatalf("token changed to %q", again)
	}
}

func TestSeqNeverGoesBackAfterAClaim(t *testing.T) {
	s := openStore(t, t.TempDir(), newClock())
	token, _ := s.Address("family-a")
	a, _, _ := s.Add(token, Alert{Kind: KindUnread, Subject: "one"})
	s.Claim("family-a", a.ID)
	b, _, _ := s.Add(token, Alert{Kind: KindUnread, Subject: "two"})
	if b.Seq <= a.Seq {
		t.Fatalf("seq %d after %d", b.Seq, a.Seq)
	}
}

func TestAConfirmLinkIsKeptListedAndSurvivesARestart(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	s := openStore(t, dir, c)
	token, _ := s.Address("family-a")
	link := "https://mail.google.com/mail/vf-%5BMADE-UP%5D--" + strings.Repeat("a", MaxFieldRunes)
	added, _, err := s.Add(token, Alert{Kind: KindForwardConfirm, Link: link})
	if err != nil {
		t.Fatalf("Add: %v (a real link is longer than a text field)", err)
	}
	if got := openStore(t, dir, c).List("family-a", 0); len(got) != 1 || got[0] != added || got[0].Link != link {
		t.Fatalf("after a restart: %+v", got)
	}
}

func TestAnAlertsFileFromBeforeLinksStillLoads(t *testing.T) {
	dir := t.TempDir()
	old := `{"nextSeq":1,"addresses":{"family-a":"abcdefghijkl"},"alerts":[{"id":"0123456789abcdef","seq":1,"kind":"unread","subject":"(Gmail Forwarding Confirmation","family":"family-a","receivedAt":"2026-11-03T20:12:00Z"}]}`
	if err := os.WriteFile(filepath.Join(dir, fileName), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	got := openStore(t, dir, newClock()).List("family-a", 0)
	if len(got) != 1 || got[0].Kind != KindUnread || got[0].Link != "" {
		t.Fatalf("old file: %+v", got)
	}
	raw, _ := json.Marshal(got[0])
	if strings.Contains(string(raw), "link") {
		t.Fatalf("an alert with no link answers one: %s", raw)
	}
}

func TestAZelleSentAndADepositAreKeptWithTheirMemoAndSurviveARestart(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	s := openStore(t, dir, c)
	token, _ := s.Address("family-a")
	sent, _, err := s.Add(token, Alert{Kind: KindZelleSent, Amount: "25.00", Merchant: "Sam Example", Last4: "5678", Memo: "Example lawn care", When: "2026-11-02T11:34:07-05:00"})
	if err != nil {
		t.Fatalf("Add zelle-sent: %v", err)
	}
	deposit, _, err := s.Add(token, Alert{Kind: KindDeposit, Amount: "64.20", Merchant: "ACH DEP EXAMPLE", Last4: "5678"})
	if err != nil {
		t.Fatalf("Add deposit: %v", err)
	}
	got := openStore(t, dir, c).List("family-a", 0)
	if len(got) != 2 || got[0] != sent || got[1] != deposit || got[0].Memo != "Example lawn care" {
		t.Fatalf("after a restart: %+v", got)
	}
	raw, _ := json.Marshal(deposit)
	if strings.Contains(string(raw), "memo") {
		t.Fatalf("an alert with no memo answers one: %s", raw)
	}
}

func TestAnAmazonAlertIsKeptWithItsOrderNumberAndItemsAndSurvivesARestart(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	s := openStore(t, dir, c)
	token, _ := s.Address("family-a")
	order, _, err := s.Add(token, Alert{Kind: KindAmazon, Amount: "42.17", Merchant: "Amazon", OrderID: "111-0000000-0000000", Items: "2 Widgets, 1 Kitchen Gadgets"})
	if err != nil {
		t.Fatalf("Add amazon: %v", err)
	}
	plain, _, err := s.Add(token, Alert{Kind: KindAmazon, Amount: "9.38", Merchant: "Amazon"})
	if err != nil {
		t.Fatalf("Add amazon without an order: %v", err)
	}
	got := openStore(t, dir, c).List("family-a", 0)
	if len(got) != 2 || got[0] != order || got[0].OrderID != "111-0000000-0000000" || got[0].Items != "2 Widgets, 1 Kitchen Gadgets" {
		t.Fatalf("after a restart: %+v", got)
	}
	raw, _ := json.Marshal(order)
	if !strings.Contains(string(raw), `"order_id":"111-0000000-0000000"`) || !strings.Contains(string(raw), `"items":"2 Widgets, 1 Kitchen Gadgets"`) {
		t.Fatalf("the alert read back is %s", raw)
	}
	raw, _ = json.Marshal(plain)
	if strings.Contains(string(raw), "order_id") || strings.Contains(string(raw), "items") {
		t.Fatalf("an alert with no order answers one: %s", raw)
	}
	long := strings.Repeat("x", MaxFieldRunes+1)
	for name, a := range map[string]Alert{"order_id": {Kind: KindAmazon, OrderID: long}, "items": {Kind: KindAmazon, Items: long}} {
		if _, _, err := s.Add(token, a); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("a %s over the limit: err = %v, want a refusal naming it", name, err)
		}
	}
}

// A confirm link is https, on one of Gmail's own hosts exactly (the ones real
// confirmations have carried: mail.google.com, mail-settings.google.com in
// 2021, isolated.mail.google.com in 2012), the /mail/vf- path, a token and
// nothing more; the cancel link (uf-) and every other host are refused.
func TestAConfirmLinkIsOnAnExactAllowListOfGmailHosts(t *testing.T) {
	for _, host := range []string{"mail.google.com", "mail-settings.google.com", "isolated.mail.google.com"} {
		if link := "https://" + host + "/mail/vf-%5BMADE-UP%5D-y_z"; !IsConfirmLink(link) {
			t.Errorf("%s refused", link)
		}
	}
	for _, link := range []string{
		"https://mail-settings.google.com/mail/uf-%5BMADE-UP%5D-y",
		"https://isolated.mail.google.com/mail/uf-0a1b-x%40example.org-tlr-y",
		"https://google.com/mail/vf-%5BMADE-UP%5D-y",
		"https://accounts.google.com/mail/vf-%5BMADE-UP%5D-y",
		"https://settings.google.com/mail/vf-%5BMADE-UP%5D-y",
		"https://evil.mail-settings.google.com/mail/vf-%5BMADE-UP%5D-y",
		"https://notmail-settings.google.com/mail/vf-%5BMADE-UP%5D-y",
		"https://isolated.mail.google.com.evil.example/mail/vf-%5BMADE-UP%5D-y",
		"https://mail-settings.google.com:8443/mail/vf-%5BMADE-UP%5D-y",
		"https://mail-settings.google.com@evil.example/mail/vf-%5BMADE-UP%5D-y",
		"http://mail-settings.google.com/mail/vf-%5BMADE-UP%5D-y",
		"https://mail-settings.google.com/mail/vf-%5BMADE-UP%5D-y?continue=https://evil.example",
		"https://mail-settings.google.com/mail/vf-%5BMADE-UP%5D-y#x",
		"https://mail-settings.google.com/settings/vf-%5BMADE-UP%5D-y",
	} {
		if IsConfirmLink(link) {
			t.Errorf("%s accepted", link)
		}
	}
	s := openStore(t, t.TempDir(), newClock())
	token, _ := s.Address("family-a")
	if _, _, err := s.Add(token, Alert{Kind: KindForwardConfirm, Link: "https://mail-settings.google.com/mail/vf-%5BMADE-UP%5D-y"}); err != nil {
		t.Fatalf("Add a mail-settings link: %v", err)
	}
}

// ---- sermon-notes alerts stored before the receiver stopped taking them ----

// notesPDF is n bytes that begin '%PDF-', with a marker a test can look for
// in the store's files.
func notesPDF(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i*5 + 1)
	}
	copy(b, "%PDF-1.7 NOTES-MARKER-7f3a")
	return b
}

// filesHold reports whether any file under dir holds the marker.
func filesHold(t *testing.T, dir string, marker []byte) bool {
	t.Helper()
	held := false
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if bytes.Contains(raw, marker) {
			held = true
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return held
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// A store file written before holds were a kind holds a pump's $1.00 pre-authorisation as a charge,
// waiting in the Governor's Trade Tracker. Opening it makes that alert a hold, once (mw-mr4xgrw.49).
func TestOpeningTheStoreMakesAStoredPumpHoldAHoldOnceAndChangesNothingElse(t *testing.T) {
	dir := t.TempDir()
	old := `{"nextSeq":5,"addresses":{"family-a":"abcdefghijkl"},"alerts":[` +
		`{"id":"0000000000000001","seq":1,"kind":"charge","amount":"41.27","merchant":"COSTCO GAS #0304 BROOKFIELD US","last4":"5678","when":"2026-11-07T13:01:00-05:00","family":"family-a","receivedAt":"2026-11-07T18:01:10Z"},` +
		`{"id":"0000000000000002","seq":2,"kind":"charge","amount":"1.00","merchant":"COSTCO GAS #0304 BROOKFIELD US","last4":"5678","when":"2026-11-08T13:01:00-05:00","family":"family-a","receivedAt":"2026-11-08T18:01:10Z"},` +
		`{"id":"0000000000000003","seq":3,"kind":"charge","amount":"1.00","merchant":"Example Market 0001","last4":"1234","family":"family-a","receivedAt":"2026-11-08T19:00:00Z"},` +
		`{"id":"0000000000000004","seq":4,"kind":"unread","subject":"Gas $1.00 hold","family":"family-a","receivedAt":"2026-11-08T20:00:00Z"},` +
		`{"id":"0000000000000005","seq":5,"kind":"amazon","amount":"1.00","merchant":"Amazon fuel","family":"family-a","receivedAt":"2026-11-08T21:00:00Z"}]}`
	path := filepath.Join(dir, fileName)
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	c := newClock()
	c.now = time.Date(2026, 11, 11, 12, 0, 0, 0, time.UTC)
	s := openStore(t, dir, c)
	got := s.List("family-a", 0)
	kinds := []string{}
	for _, a := range got {
		kinds = append(kinds, a.Kind)
	}
	if want := []string{"charge", "hold", "charge", "unread", "amazon"}; strings.Join(kinds, ",") != strings.Join(want, ",") {
		t.Fatalf("kinds after opening = %v, want %v", kinds, want)
	}
	if got[1].ID != "0000000000000002" || got[1].Seq != 2 || got[1].Amount != "1.00" || got[1].Merchant != "COSTCO GAS #0304 BROOKFIELD US" || got[1].Last4 != "5678" || got[1].When != "2026-11-08T13:01:00-05:00" {
		t.Fatalf("the hold lost a fact: %+v", got[1])
	}

	// the file on disk is the old one with that one kind changed, every other byte the same
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	onlyThatKind := strings.Replace(old, `"id":"0000000000000002","seq":2,"kind":"charge"`, `"id":"0000000000000002","seq":2,"kind":"hold"`, 1)
	if string(raw) != onlyThatKind {
		t.Fatalf("file after opening =\n%s\nwant\n%s", raw, onlyThatKind)
	}

	// a second start changes nothing
	again := openStore(t, dir, c)
	if got2 := again.List("family-a", 0); len(got2) != len(got) {
		t.Fatalf("second start: %+v", got2)
	} else {
		for i := range got {
			if got2[i] != got[i] {
				t.Fatalf("second start changed %+v to %+v", got[i], got2[i])
			}
		}
	}
	raw2, _ := os.ReadFile(path)
	if string(raw2) != string(raw) {
		t.Fatalf("a second start rewrote the file:\n%s", raw2)
	}
}

func TestOpeningAStoreWithNoPumpHoldDoesNotWriteTheFile(t *testing.T) {
	dir := t.TempDir()
	old := `{"nextSeq":1,"addresses":{"family-a":"abcdefghijkl"},"alerts":[{"id":"0000000000000001","seq":1,"kind":"charge","amount":"9.99","merchant":"Shop","family":"family-a","receivedAt":"2026-11-08T18:01:10Z"}]}` + "\n  "
	path := filepath.Join(dir, fileName)
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	openStore(t, dir, newClock())
	if raw, _ := os.ReadFile(path); string(raw) != old {
		t.Fatalf("the file was rewritten: %s", raw)
	}
}

// legacyStore writes a store file as it stood before mw-qtu3zvz.318: a family "sermons" with its address, a
// sermon-notes alert received at `received` with its notes beside it, and a charge of another family; it answers
// the sermon-notes alert's id.
func legacyStore(t *testing.T, dir string, received time.Time, pdf []byte) (id string) {
	t.Helper()
	id = "00000000feedface"
	file := map[string]any{
		"nextSeq":   2,
		"addresses": map[string]string{"sermons": "sermonstoken", "bank": "banktoken000"},
		"alerts": []map[string]any{
			{"id": id, "seq": 1, "kind": "sermon-notes", "title": "The Day of the Lord", "reference": "2 Peter 3:10-18", "when": "2026-11-08T00:00:00-05:00",
				"notes_sha256": sha256Hex(pdf), "notes_size": len(pdf), "family": "sermons", "receivedAt": received.Format(time.RFC3339)},
			{"id": "00000000cafef00d", "seq": 2, "kind": "charge", "amount": "9.38", "family": "bank", "receivedAt": received.Format(time.RFC3339)},
		},
	}
	raw, err := json.Marshal(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "alerts.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "alert-notes"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "alert-notes", id+".pdf"), pdf, 0o600); err != nil {
		t.Fatal(err)
	}
	return id
}

// A sermon-notes alert stored before the receiver stopped taking Subsplash's notes is still listed, for its
// family only, with its title, reference and the notes' hash and size; its PDF is still served to that family,
// and both survive a restart.
func TestAStoredSermonNotesAlertIsStillListedAndItsNotesServed(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	pdf := notesPDF(3000)
	id := legacyStore(t, dir, c.now, pdf)
	for _, s := range []*Store{openStore(t, dir, c), openStore(t, dir, c)} {
		got := s.List("sermons", 0)
		if len(got) != 1 || got[0].ID != id || got[0].Kind != KindSermonNotes || got[0].Title != "The Day of the Lord" || got[0].Reference != "2 Peter 3:10-18" ||
			got[0].NotesSHA256 != sha256Hex(pdf) || got[0].NotesSize != len(pdf) {
			t.Fatalf("the sermons family's feed = %+v, want its sermon-notes alert as stored", got)
		}
		if bytes, found, err := s.Notes("sermons", id); err != nil || !found || string(bytes) != string(pdf) {
			t.Fatalf("Notes = %d bytes, %v, %v; want the stored PDF", len(bytes), found, err)
		}
		if _, found, _ := s.Notes("bank", id); found {
			t.Fatal("another family was given the notes")
		}
		for _, a := range s.List("bank", 0) {
			if a.Kind == KindSermonNotes {
				t.Fatalf("another family's feed lists a sermon-notes alert: %+v", a)
			}
		}
	}
}

// Claiming such an alert removes its notes with it, and nothing of the PDF is left in the store's files.
func TestClaimingAStoredSermonNotesAlertRemovesItsNotes(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	id := legacyStore(t, dir, c.now, notesPDF(2000))
	s := openStore(t, dir, c)
	if !filesHold(t, dir, []byte("NOTES-MARKER-7f3a")) {
		t.Fatal("the notes are not in the store's files: the test checks nothing")
	}
	if found, err := s.Claim("sermons", id); !found || err != nil {
		t.Fatalf("Claim = %v, %v", found, err)
	}
	if _, found, _ := s.Notes("sermons", id); found {
		t.Fatal("the notes are served after the claim")
	}
	if filesHold(t, dir, []byte("NOTES-MARKER-7f3a")) {
		t.Fatal("the notes are left in the store's files after the claim")
	}
}

// The 30-day forgetting removes such an alert's notes with it, as it does any alert; until then nothing removes
// them, and notes no alert names (left by a crash) are swept too.
func TestTheSweepKeepsAStoredSermonNotesAlertsNotesUntilItIsThirtyDaysOld(t *testing.T) {
	dir, c := t.TempDir(), newClock()
	id := legacyStore(t, dir, c.now, notesPDF(2000))
	s := openStore(t, dir, c)
	c.now = c.now.Add(29 * 24 * time.Hour)
	if n, err := s.Sweep(); err != nil || n != 0 {
		t.Fatalf("Sweep at 29 days = %d, %v, want nothing dropped", n, err)
	}
	if _, found, _ := s.Notes("sermons", id); !found {
		t.Fatal("the notes were taken before the alert is 30 days old")
	}
	stray := filepath.Join(dir, "alert-notes", "00000000deadbeef.pdf")
	if err := os.WriteFile(stray, []byte("%PDF- STRAY-NOTES"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Sweep(); err != nil {
		t.Fatal(err)
	}
	if filesHold(t, dir, []byte("STRAY-NOTES")) {
		t.Fatal("notes no alert names were left by the sweep")
	}
	if _, found, _ := s.Notes("sermons", id); !found {
		t.Fatal("the stray sweep took a kept alert's notes")
	}
	c.now = c.now.Add(2 * 24 * time.Hour)
	if n, err := s.Sweep(); err != nil || n != 2 {
		t.Fatalf("Sweep at 31 days = %d, %v, want both alerts dropped", n, err)
	}
	if filesHold(t, dir, []byte("NOTES-MARKER-7f3a")) {
		t.Fatal("the swept alert's notes are left in the store's files")
	}
}
