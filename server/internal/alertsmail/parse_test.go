package alertsmail

import (
	"bytes"
	"log"
	"net/mail"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/Jonathan-A-White/postern/server/internal/alerts"
)

// The Chase, Citi, PNC and Amazon fixtures are built by hand from the visible fields
// of real mails printed from Gmail, with every card number, order id, name,
// address and merchant made up and the headers and MIME structure written to
// look right: none is a raw mail. gmail-confirm.eml is the shape of a real raw
// mail (caught 2026-11-03), its values made up.

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestCardAlertsYieldAmountMerchantLast4AndWhen(t *testing.T) {
	for _, tc := range []struct {
		file string
		want Facts
	}{
		{"chase.eml", Facts{Kind: alerts.KindCharge, Amount: "9.38", Merchant: "Example Market 0001", Last4: "1234", When: "2026-11-02T12:42:00-05:00"}},
		{"chase-amazon.eml", Facts{Kind: alerts.KindCharge, Amount: "42.17", Merchant: "AMAZON MKTPLACE PMTS", Last4: "1234", When: "2026-10-21T03:12:00-04:00"}},
		{"citi.eml", Facts{Kind: alerts.KindCharge, Amount: "187.53", Merchant: "EXAMPLE OUTFITTERS NEW YORK USA", Last4: "4321", When: "2026-10-31T16:53:00-04:00"}},
		{"citi-costco.eml", Facts{Kind: alerts.KindCharge, Amount: "76.25", Merchant: "EXAMPLE CLUB *ANNUAL RENEWAL 800-555-0100 US", Last4: "8765", When: "2026-11-01T08:18:00-05:00"}},
		// Target's mail has no time of its own: its when is the mail's Date.
		{"target.eml", Facts{Kind: alerts.KindCharge, Amount: "41.27", Merchant: "EXAMPLE STORE 0001 555 0100", Last4: "2468", When: "2026-12-08T10:14:00-05:00"}},
	} {
		t.Run(tc.file, func(t *testing.T) {
			if got := Parse(fixture(t, tc.file)); got != tc.want {
				t.Fatalf("Parse(%s) =\n %+v\nwant\n %+v", tc.file, got, tc.want)
			}
		})
	}
}

// A pump's $1.00 pre-authorisation never posts as $1.00 and the real amount comes later, so it is a
// hold, not a charge to sort (mw-mr4xgrw.49). The fixtures are the shape of the Governor's Costco Gas
// alert with the card and name made up.
func TestAPumpHoldAtAFuelSellerIsAHoldWhicheverBankSentIt(t *testing.T) {
	for _, tc := range []struct {
		file string
		want Facts
	}{
		{"chase-gas-hold.eml", Facts{Kind: alerts.KindHold, Amount: "1.00", Merchant: "COSTCO GAS #0304 BROOKFIELD US", Last4: "5678", When: "2026-11-08T13:01:00-05:00"}},
		{"citi-gas-hold.eml", Facts{Kind: alerts.KindHold, Amount: "1.00", Merchant: "COSTCO GAS #0304 BROOKFIELD US", Last4: "5678", When: "2026-11-08T13:01:00-05:00"}},
		// a Google Pay card check: $1.00 at GOOGLE*GPAY TEMP, never posted (mw-6ww.148.43)
		{"chase-gpay-hold.eml", Facts{Kind: alerts.KindHold, Amount: "1.00", Merchant: "GOOGLE*GPAY TEMP MOUNTAIN VIEW USA", Last4: "5678", When: "2026-11-08T13:01:00-05:00"}},
		{"citi-gpay-hold.eml", Facts{Kind: alerts.KindHold, Amount: "1.00", Merchant: "GOOGLE*GPAY TEMP MOUNTAIN VIEW USA", Last4: "5678", When: "2026-11-08T13:01:00-05:00"}},
	} {
		t.Run(tc.file, func(t *testing.T) {
			if got := Parse(fixture(t, tc.file)); got != tc.want {
				t.Fatalf("Parse(%s) =\n %+v\nwant\n %+v", tc.file, got, tc.want)
			}
			if alert := tc.want.Alert(); alert.Kind != "hold" {
				t.Fatalf("alert = %+v, want kind hold", alert)
			}
		})
	}
}

func TestOnlyExactlyOneDollarAtAFuelSellerIsAHold(t *testing.T) {
	for _, file := range []string{"chase-gas-hold.eml", "citi-gas-hold.eml"} {
		raw := string(fixture(t, file))
		for _, tc := range []struct {
			name, from, to string
			want           string
		}{
			{"the real fill-up", "$1.00", "$41.27", alerts.KindCharge},
			{"a hold at a shop", "COSTCO GAS #0304", "EXAMPLE MARKET #0304", alerts.KindCharge},
			{"a hold at a pump brand", "COSTCO GAS #0304", "SHELL OIL 0304", alerts.KindHold},
		} {
			t.Run(file+" "+tc.name, func(t *testing.T) {
				got := Parse([]byte(strings.ReplaceAll(raw, tc.from, tc.to)))
				if got.Kind != tc.want {
					t.Fatalf("Parse = %+v, want kind %s", got, tc.want)
				}
				if tc.want == alerts.KindCharge && (got.Amount == "" || got.Merchant == "") {
					t.Fatalf("a charge lost its facts: %+v", got)
				}
			})
		}
	}
}

// A real charge from the same Google Pay card, and $1.00 at an ordinary shop, are still charges and still
// push (mw-6ww.148.43).
func TestOnlyExactlyOneDollarAtGooglePayTempIsAHold(t *testing.T) {
	for _, file := range []string{"chase-gpay-hold.eml", "citi-gpay-hold.eml"} {
		raw := string(fixture(t, file))
		for _, tc := range []struct {
			name, from, to string
			want           string
		}{
			{"a real charge from the same card", "$1.00", "$12.99", alerts.KindCharge},
			{"a dollar at an ordinary shop", "GOOGLE*GPAY TEMP", "TEMPE MARKET", alerts.KindCharge},
			{"a dollar at another Google charge", "GOOGLE*GPAY TEMP", "GOOGLE*YOUTUBEPREMIUM", alerts.KindCharge},
		} {
			t.Run(file+" "+tc.name, func(t *testing.T) {
				got := Parse([]byte(strings.ReplaceAll(raw, tc.from, tc.to)))
				if got.Kind != tc.want {
					t.Fatalf("Parse = %+v, want kind %s", got, tc.want)
				}
				if got.Amount == "" || got.Merchant == "" {
					t.Fatalf("a charge lost its facts: %+v", got)
				}
			})
		}
	}
}

func TestAPNCZelleSentAlertYieldsPayeeAmountDateAndMemo(t *testing.T) {
	got := Parse(fixture(t, "pnc-zelle-sent.eml"))
	want := Facts{Kind: alerts.KindZelleSent, Amount: "25.00", Merchant: "Sam Example", Last4: "5678",
		When: "2026-11-02T11:34:07-05:00", Memo: "Example lawn care"}
	if got != want {
		t.Fatalf("Parse(pnc-zelle-sent.eml) =\n %+v\nwant\n %+v", got, want)
	}
	if alert := got.Alert(); alert.Memo != "Example lawn care" || alert.Merchant != "Sam Example" || alert.Kind != "zelle-sent" {
		t.Fatalf("alert = %+v, want the memo and payee kept", alert)
	}
}

// The payment date alone is the day; the mail's own time is kept when the mail
// came the same day, and a payment with no memo has none (the next row's label
// is not its memo).
func TestAPNCZelleSentWithNoMemoHasNoMemoAndABodyDateOnADifferentDayIsMidnight(t *testing.T) {
	raw := "From: PNC Alerts <pncalerts@pnc.com>\r\nDate: Tue, 3 Nov 2026 09:00:00 -0500\r\n" +
		"Subject: You sent a Zelle\u00ae payment to Sam Example\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n" +
		"You Sent a Payment to Sam Example\r\nFrom Account: x5678\r\nAmount: $10.00\r\nPayment Date: 11/02/26\r\nMemo:\r\nTransaction ID: PNCEXAMPLE02\r\n"
	got := Parse([]byte(raw))
	want := Facts{Kind: alerts.KindZelleSent, Amount: "10.00", Merchant: "Sam Example", Last4: "5678", When: "2026-11-02T00:00:00-05:00"}
	if got != want {
		t.Fatalf("Parse(no memo) =\n %+v\nwant\n %+v", got, want)
	}
}

func TestAPNCDepositAlertYieldsPayerAmountAndDate(t *testing.T) {
	got := Parse(fixture(t, "pnc-deposit.eml"))
	want := Facts{Kind: alerts.KindDeposit, Amount: "64.20", Merchant: "ACH DEP EXAMPLE CARDS CASH REWARD", Last4: "5678",
		When: "2026-11-01T00:00:00-04:00"}
	if got != want {
		t.Fatalf("Parse(pnc-deposit.eml) =\n %+v\nwant\n %+v", got, want)
	}
}

// Any other PNC mail, and a PNC-looking mail from anyone else, is unread with
// its subject only.
func TestAnyOtherPNCMailIsUnreadWithItsSubject(t *testing.T) {
	zelle := string(fixture(t, "pnc-zelle-sent.eml"))
	for name, raw := range map[string]string{
		"a statement notice":          "From: PNC Alerts <pncalerts@pnc.com>\r\nSubject: Your statement is ready\r\nContent-Type: text/plain\r\n\r\nAmount: $10.00\r\nDate: 11/01/26\r\n",
		"a zelle received":            "From: PNC Alerts <pncalerts@pnc.com>\r\nSubject: You received a Zelle\u00ae payment from Sam Example\r\nContent-Type: text/plain\r\n\r\nAmount: $10.00\r\nPayment Date: 11/01/26\r\n",
		"a deposit, no amount":        "From: PNC Alerts <pncalerts@pnc.com>\r\nSubject: A deposit was credited to your account.\r\nContent-Type: text/plain\r\n\r\nDeposit made by: SOMEONE\r\n",
		"a zelle from another domain": strings.Replace(zelle, "pncalerts@pnc.com", "pncalerts@pnc.example.com", 2),
	} {
		got := Parse([]byte(raw))
		if got.Kind != alerts.KindUnread || got.Amount != "" || got.Merchant != "" || got.Memo != "" || got.Subject == "" {
			t.Errorf("%s: Parse = %+v, want unread with its subject only", name, got)
		}
	}
}

func TestAnAmazonOrderYieldsItsOrderIDItemsAndTotal(t *testing.T) {
	got := Parse(fixture(t, "amazon-order.eml"))
	want := Facts{Kind: alerts.KindAmazon, Amount: "42.17", Merchant: "Amazon", When: "2026-10-20T23:46:12-04:00",
		OrderID: "111-0000000-0000000", Items: "2 Widgets, 1 Kitchen Gadgets"}
	if got != want {
		t.Fatalf("Parse(amazon-order.eml) =\n %+v\nwant\n %+v", got, want)
	}
}

// parseAmazon reads the order's grand total in each shape a mail's table gives it
// (the fixtures amazon-total-*.eml): the amount on the label's line, on the next
// non-empty line after a bare label, or in an amount column after a label column,
// where the first amount is the subtotal's and never the grand total's.
func TestAnAmazonGrandTotalIsReadInEachShapeAMailGivesIt(t *testing.T) {
	for _, tc := range []struct{ file, shape string }{
		{"amazon-order.eml", "the amount in the cell after the label"},
		{"amazon-total-same-line.eml", "the amount on the label's line"},
		{"amazon-total-next-line.eml", "the amount on the next non-empty line after a bare label"},
		{"amazon-total-columns.eml", "a label column, then an amount column (Subtotal 25.00, Shipping 10.00, Grand Total 42.17)"},
	} {
		t.Run(tc.file, func(t *testing.T) {
			got := Parse(fixture(t, tc.file))
			if got.Kind != alerts.KindAmazon || got.Amount != "42.17" {
				t.Fatalf("Parse(%s) = %+v, want the grand total 42.17 read from %s", tc.file, got, tc.shape)
			}
		})
	}
}

// A mail with an "Order Total" (25.00, the items before shipping and tax) and
// later a "Grand Total" (42.17, what the card is charged) is read as the Grand
// Total: the Grand Total wins over the Order Total wherever each is, and of the
// same label seen twice the last readable one wins, as a summary follows its items.
func TestAnAmazonGrandTotalBeatsAnOrderTotalAndALaterLabelBeatsAnEarlierOne(t *testing.T) {
	if got := Parse(fixture(t, "amazon-total-twice.eml")); got.Amount != "42.17" {
		t.Errorf("Order Total 25.00 then Grand Total 42.17: Amount = %q, want 42.17", got.Amount)
	}
	mail := func(lines ...string) []byte {
		return []byte("From: Amazon.com <auto-confirm@amazon.com>\r\nSubject: Ordered: Widget\r\nContent-Type: text/plain\r\n\r\nOrder # 111-0000000-0000000\r\n" + strings.Join(lines, "\r\n") + "\r\n")
	}
	for name, tc := range map[string]struct {
		raw  []byte
		want string
	}{
		"grand total first, order total after": {mail("Grand Total: $42.17", "Order Total: $25.00"), "42.17"},
		"order total only":                     {mail("Order Total: $25.00"), "25.00"},
		"two grand totals":                     {mail("Grand Total: $25.00", "Grand Total: $42.17"), "42.17"},
		"a later grand total with no amount":   {mail("Grand Total: $42.17", "Grand Total:", "Questions? Call us."), "42.17"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := Parse(tc.raw); got.Amount != tc.want {
				t.Errorf("Amount = %q, want %q", got.Amount, tc.want)
			}
		})
	}
}

// A mail with no readable total gives Amount empty, never "0.00".
func TestAnAmazonMailWithNoReadableTotalHasNoAmount(t *testing.T) {
	got := Parse(fixture(t, "amazon-no-total.eml"))
	if got.Kind != alerts.KindAmazon || got.OrderID != "111-0000000-0000000" {
		t.Fatalf("Parse(amazon-no-total.eml) = %+v, want an Amazon alert with its order id", got)
	}
	if got.Amount != "" {
		t.Errorf("Amount = %q, want empty", got.Amount)
	}
	if a := got.Alert(); a.Amount != "" {
		t.Errorf("Alert().Amount = %q, want empty", a.Amount)
	}
}

// Sweep (mw-6ww.148.9): Chase, Citi and PNC read an amount through m.value ("Amount" then its
// value on the next line when the line has none) and money(), which reads
// nothing for a line that is not an amount, so a label with its amount on another line is read
// and one with no amount is unread, never 0.00. Their mails are rows of one label and one
// value, never a label column followed by an amount column (a first-match fault only a total of
// several amounts has), and each label is looked for by its whole name ("Threshold amount:" is not "Amount:").
func TestCardAndBankAmountsOnTheNextLineAreRead(t *testing.T) {
	mail := func(from, subject string, lines ...string) []byte {
		return []byte("From: x <" + from + ">\r\nDate: Mon, 2 Nov 2026 12:42:00 -0500\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\n" + strings.Join(lines, "\r\n") + "\r\n")
	}
	for name, tc := range map[string]struct {
		raw  []byte
		want string
	}{
		"chase":              {mail("alerts@chase.com", "Your card", "Merchant", "ACME", "Account", "Prime Visa (...1234)", "Amount", "$9.38"), "9.38"},
		"citi":               {mail("alerts@citi.com", "A transaction was made", "Amount:", "$187.53", "Merchant", "ACME", "Card Ending In", "4321"), "187.53"},
		"pnc zelle":          {mail("pncalerts@pnc.com", "You sent a Zelle® payment to Sam Example", "From Account:", "x1234", "Amount:", "$25.00"), "25.00"},
		"pnc deposit":        {mail("pncalerts@pnc.com", "A deposit was credited to your account.", "Threshold amount:", "$10.00", "Amount:", "$64.20", "Deposit made by:", "SOMEONE"), "64.20"},
		"pnc deposit, later": {mail("pncalerts@pnc.com", "A deposit was credited to your account.", "Amount:", "$64.20", "Amount:", "$10.00"), "64.20"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := Parse(tc.raw); got.Amount != tc.want {
				t.Errorf("Parse = %+v, want Amount %q", got, tc.want)
			}
		})
	}
	// No amount: unread, not a charge of 0.00.
	for name, raw := range map[string][]byte{
		"chase": mail("alerts@chase.com", "Your card", "Merchant", "ACME", "Amount", "Merchant"),
		"citi":  mail("alerts@citi.com", "A transaction was made", "Amount:", "Merchant", "ACME"),
	} {
		if got := Parse(raw); got.Kind != alerts.KindUnread {
			t.Errorf("%s with no amount: Parse = %+v, want unread", name, got)
		}
	}
}

func TestAnAmazonShipmentYieldsItsOrderID(t *testing.T) {
	raw := "From: Amazon.com <shipment-tracking@amazon.com>\r\n" +
		"Date: Thu, 22 Oct 2026 10:00:00 -0400\r\n" +
		"Subject: Shipped: \"Widget, blue...\" and 1 more item\r\n" +
		"Content-Type: text/plain; charset=UTF-8\r\n\r\n" +
		"Your package was shipped!\r\nOrder # 111-0000000-0000000\r\n"
	got := Parse([]byte(raw))
	want := Facts{Kind: alerts.KindAmazon, Merchant: "Amazon", When: "2026-10-22T10:00:00-04:00", OrderID: "111-0000000-0000000"}
	if got != want {
		t.Fatalf("Parse(shipment) =\n %+v\nwant\n %+v", got, want)
	}
}

const confirmLink = "https://mail.google.com/mail/vf-%5BMADE-UP-CONFIRM-TOKEN%5D--r8dYHz83JJWhOIEjymPq3BFiaY"

// gmailConfirmMail is a forwarding confirmation as Gmail sends it, with the
// sender and the body's link lines the test chooses.
func gmailConfirmMail(from string, body ...string) []byte {
	return []byte("Date: Tue, 3 Nov 2026 15:15:48 -0500\r\n" +
		"Subject: (Gmail Forwarding Confirmation - Receive Mail from someone@gmail.com\r\n" +
		"From: Gmail Team <" + from + ">\r\n" +
		"Content-Type: text/plain; charset=\"UTF-8\"\r\n\r\n" +
		strings.Join(body, "\r\n") + "\r\n")
}

// gmail-confirm.eml is the real mail's shape (caught 2026-11-03, values made
// up): a link to confirm and a link to cancel, and no confirmation code.
func TestGmailsRealForwardingConfirmationYieldsItsConfirmLink(t *testing.T) {
	got := Parse(fixture(t, "gmail-confirm.eml"))
	want := Facts{Kind: alerts.KindForwardConfirm, When: "2026-11-03T15:15:48-05:00", Link: confirmLink}
	if got != want {
		t.Fatalf("Parse(gmail-confirm.eml) =\n %+v\nwant\n %+v", got, want)
	}
	if strings.Contains(got.Link, "/uf-") {
		t.Fatalf("the cancel link was kept: %s", got.Link)
	}
	if alert := got.Alert(); alert.Link != confirmLink || alert.Subject != "" {
		t.Fatalf("alert = %+v, want the confirm link and no subject", alert)
	}
}

func TestGmailsConfirmationCodeIsStillReadWhenItComes(t *testing.T) {
	for name, raw := range map[string][]byte{
		"in the subject": []byte("From: Gmail Team <forwarding-noreply@google.com>\r\n" +
			"Subject: (#123456789) Gmail Forwarding Confirmation - Receive Mail from pat@example.com\r\n\r\nHello\r\n"),
		"in the body": gmailConfirmMail("forwarding-noreply@google.com", "Confirmation code: 123456789"),
	} {
		got := Parse(raw)
		if got.Kind != alerts.KindForwardConfirm || got.Code != "123456789" || got.Link != "" {
			t.Fatalf("%s: Parse = %+v, want forward-confirm with code 123456789", name, got)
		}
	}
	both := Parse(gmailConfirmMail("forwarding-noreply@google.com", "Confirmation code: 123456789", confirmLink))
	if both.Code != "123456789" || both.Link != confirmLink {
		t.Fatalf("a mail with both: %+v", both)
	}
}

// The mail Gmail sent him on 2026-11-10 (mw-qtu3zvz.49.5) was filed unread:
// its subject had no code and its link, as Google's real mails show it, is on
// mail-settings.google.com, not mail.google.com. gmail-confirm-mail-settings.eml
// is that shape, quoted-printable with the link wrapped by soft breaks, its
// token and addresses made up.
func TestGmailsConfirmationOnMailSettingsYieldsItsConfirmLink(t *testing.T) {
	got := Parse(fixture(t, "gmail-confirm-mail-settings.eml"))
	want := Facts{Kind: alerts.KindForwardConfirm, When: "2026-11-09T20:32:10-05:00",
		Link: "https://mail-settings.google.com/mail/vf-%5BMADE-UP-SETTINGS_CONFIRM-TOKEN-0123456789abcdefABCDEF%5D-MadeUpSuffix0123456789ab"}
	if got != want {
		t.Fatalf("Parse(gmail-confirm-mail-settings.eml) =\n %+v\nwant\n %+v", got, want)
	}
	if alert := got.Alert(); alert.Link != want.Link || alert.Subject != "" {
		t.Fatalf("alert = %+v, want the confirm link and no subject", alert)
	}
}

// Each real confirmation read in an archive, values made up: a 2021 mail
// (lkml.rescloud.iu.edu/2101.2/01750.html), its link on mail-settings.google.com,
// and a 2012 mail (lists.ubuntu.com/archives/ubuntu-sn/2012-July/000010.html),
// its link on isolated.mail.google.com; both with a code and a cancel link.
func TestEveryRealConfirmationShapeYieldsItsConfirmLink(t *testing.T) {
	for _, tc := range []struct {
		file string
		want Facts
	}{
		{"gmail-confirm-2021.eml", Facts{Kind: alerts.KindForwardConfirm, When: "2021-01-18T13:13:39-05:00", Code: "12345678",
			Link: "https://mail-settings.google.com/mail/vf-%5BMADE-UP-2021_CONFIRM-TOKEN-0123456789abcdef%5D-MadeUpSuffix-0123456789"}},
		{"gmail-confirm-2012.eml", Facts{Kind: alerts.KindForwardConfirm, When: "2012-07-10T14:43:27Z", Code: "87654321",
			Link: "https://isolated.mail.google.com/mail/vf-0a1b2c3d4e-abcdefghijkl%40alerts.allmymind.org-tlr-MadeUp_Token-01"}},
	} {
		t.Run(tc.file, func(t *testing.T) {
			if got := Parse(fixture(t, tc.file)); got != tc.want {
				t.Fatalf("Parse(%s) =\n %+v\nwant\n %+v", tc.file, got, tc.want)
			}
		})
	}
}

// A mail to a family's address can be forged, and From with it: the link on
// the family's screen is only ever one Gmail's confirmation can carry.
func TestAForgedConfirmationKeepsNoLinkAndIsUnread(t *testing.T) {
	cancel := "https://mail.google.com/mail/uf-%5BMADE-UP-CANCEL-TOKEN%5D--r8dYHz83JJWhOIEjymPq3BFiaY"
	for name, raw := range map[string][]byte{
		"from another domain":            gmailConfirmMail("forwarding-noreply@example.com", confirmLink),
		"from a look-alike domain":       gmailConfirmMail("forwarding-noreply@google.com.evil.example", confirmLink),
		"from a domain ending in it":     gmailConfirmMail("forwarding-noreply@notgoogle.com", confirmLink),
		"from no one":                    []byte("Subject: (Gmail Forwarding Confirmation - Receive Mail from x\r\n\r\n" + confirmLink + "\r\n"),
		"a link on another host":         gmailConfirmMail("forwarding-noreply@google.com", "https://evil.example/mail/vf-%5BX%5D--y"),
		"a link on a look-alike host":    gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com.evil.example/mail/vf-%5BX%5D--y"),
		"a link with userinfo":           gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com@evil.example/mail/vf-%5BX%5D--y"),
		"a link on a sibling host":       gmailConfirmMail("forwarding-noreply@google.com", "https://accounts.google.com/mail/vf-%5BX%5D--y"),
		"a link on google.com itself":    gmailConfirmMail("forwarding-noreply@google.com", "https://google.com/mail/vf-%5BX%5D--y"),
		"a link under an allowed host":   gmailConfirmMail("forwarding-noreply@google.com", "https://evil.mail-settings.google.com/mail/vf-%5BX%5D--y"),
		"a link on a host ending in it":  gmailConfirmMail("forwarding-noreply@google.com", "https://notmail-settings.google.com/mail/vf-%5BX%5D--y"),
		"a link past an allowed host":    gmailConfirmMail("forwarding-noreply@google.com", "https://isolated.mail.google.com.evil.example/mail/vf-%5BX%5D--y"),
		"a link with a port":             gmailConfirmMail("forwarding-noreply@google.com", "https://mail-settings.google.com:8443/mail/vf-%5BX%5D--y"),
		"the settings cancel link":       gmailConfirmMail("forwarding-noreply@google.com", "https://mail-settings.google.com/mail/uf-%5BX%5D--y"),
		"the isolated cancel link":       gmailConfirmMail("forwarding-noreply@google.com", "https://isolated.mail.google.com/mail/uf-0a1b-x%40example.org-tlr-y"),
		"a settings link redirecting":    gmailConfirmMail("forwarding-noreply@google.com", "https://mail-settings.google.com/mail/vf-%5BX%5D--y?continue=https://evil.example"),
		"a settings link from elsewhere": gmailConfirmMail("forwarding-noreply@example.com", "https://mail-settings.google.com/mail/vf-%5BX%5D--y"),
		"a link over plain http":         gmailConfirmMail("forwarding-noreply@google.com", "http://mail.google.com/mail/vf-%5BX%5D--y"),
		"a link on another path":         gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com/accounts/vf-%5BX%5D--y"),
		"a link with a path before vf-":  gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com/mail/x/../vf-%5BX%5D--y"),
		"a link that redirects":          gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com/mail/vf-%5BX%5D--y?continue=https://evil.example"),
		"a link with a fragment":         gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com/mail/vf-%5BX%5D--y#https://evil.example"),
		"a link longer than any real":    gmailConfirmMail("forwarding-noreply@google.com", "https://mail.google.com/mail/vf-"+strings.Repeat("a", alerts.MaxLinkRunes)),
		"only the cancel link":           gmailConfirmMail("forwarding-noreply@google.com", cancel),
	} {
		got := Parse(raw)
		if got.Kind != alerts.KindUnread || got.Link != "" || got.Code != "" {
			t.Errorf("%s: Parse = %+v, want unread with no link", name, got)
		}
		if alert := got.Alert(); alert.Link != "" {
			t.Errorf("%s: alert keeps link %q", name, alert.Link)
		}
	}
}

func TestTheCancelLinkIsNeverKeptEvenBesideTheConfirmLink(t *testing.T) {
	cancel := "https://mail.google.com/mail/uf-%5BMADE-UP-CANCEL-TOKEN%5D--r8dYHz83JJWhOIEjymPq3BFiaY"
	got := Parse(gmailConfirmMail("forwarding-noreply@google.com", cancel, confirmLink, cancel))
	if got.Link != confirmLink {
		t.Fatalf("link = %q, want the confirm link", got.Link)
	}
}

// Postern no longer takes Subsplash's sermon notes (mw-qtu3zvz.318): the church's notes mail, with its notes PDF
// attached, is any other unread mail: its subject only, no title, no reference, no date and no notes.
func TestASubsplashNotesMailIsUnreadWithItsSubjectOnly(t *testing.T) {
	got := Parse(fixture(t, "subsplash-notes.eml"))
	want := Facts{Kind: alerts.KindUnread, Subject: `Notes for "The Day of the Lord" - 2 Peter 3:10-18`}
	if got != want {
		t.Fatalf("Parse(subsplash-notes.eml) =\n %+v\nwant\n %+v", got, want)
	}
	if alert := got.Alert(); alert != (alerts.Alert{Kind: alerts.KindUnread, Subject: want.Subject}) {
		t.Fatalf("alert = %+v, want an unread alert with its subject only", alert)
	}
}

// Whatever the sender and the shape of the subject, a "Notes for" mail is unread, and the receiver never
// makes a sermon-notes alert (a kind the store no longer takes).
func TestNoMailIsEverReadAsSermonNotes(t *testing.T) {
	for name, raw := range map[string]string{
		"subsplash, quoted title": "From: x <noreply@subsplash.com>\r\nSubject: Notes for \"Grace\" - Romans 8:1-4\r\nContent-Type: text/plain\r\n\r\nDate: Nov 1, 2026\r\n",
		"subsplash, no passage":   "From: x <noreply@mail.subsplash.com>\r\nSubject: Notes for \"Grace\"\r\nContent-Type: text/plain\r\n\r\nNov 1, 2026\r\n",
		"a forward":               "From: x <pat@example.com>\r\nSubject: Fwd: Notes for \"Grace\" - Romans 8:1-4\r\nContent-Type: text/plain\r\n\r\nNov 1, 2026\r\n",
	} {
		got := Parse([]byte(raw))
		if got.Kind != alerts.KindUnread || got.Amount != "" || got.Merchant != "" || got.Last4 != "" || got.When != "" || got.Subject == "" {
			t.Errorf("%s: Parse = %+v, want unread with its subject only", name, got)
		}
	}
}

// An attachment is never read as text: a part that is an attachment is skipped by textLines whatever its
// type, and nothing of it reaches the facts.
func TestAnAttachmentIsNeverReadAsText(t *testing.T) {
	got := Parse(fixture(t, "subsplash-notes.eml"))
	for name, field := range map[string]string{"subject": got.Subject, "memo": got.Memo, "merchant": got.Merchant} {
		if strings.Contains(field, "INVENTED-NOTES-BODY-MARKER") {
			t.Errorf("%s holds the attachment's text", name)
		}
	}
	if lines := textLines("multipart/mixed; boundary=\"b\"", "", strings.NewReader("--b\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=\"n.txt\"\r\n\r\nSECRET NOTES\r\n--b--\r\n")); len(lines) != 0 {
		t.Fatalf("an attachment was read: %q", lines)
	}
	// nor is the text inside a multipart that is attached
	nested := "--b\r\nContent-Type: multipart/alternative; boundary=\"n\"\r\nContent-Disposition: attachment\r\n\r\n--n\r\nContent-Type: text/plain\r\n\r\nSECRET NOTES\r\n--n--\r\n--b--\r\n"
	if lines := textLines("multipart/mixed; boundary=\"b\"", "", strings.NewReader(nested)); len(lines) != 0 {
		t.Fatalf("the text of an attached multipart was read: %q", lines)
	}
}

func TestAnUnknownMailYieldsUnreadWithItsSubjectOnly(t *testing.T) {
	got := Parse(fixture(t, "unknown.eml"))
	want := Facts{Kind: alerts.KindUnread, Subject: "Your November statement is ready — view it online"}
	if got != want {
		t.Fatalf("Parse(unknown.eml) = %+v, want %+v", got, want)
	}
}

func TestMailThatIsNotMailIsUnread(t *testing.T) {
	for name, raw := range map[string]string{
		"empty":                  "",
		"no headers":             "just some words\r\n",
		"a broken multipart":     "From: Chase <no.reply.alerts@chase.com>\r\nSubject: You made a transaction\r\nContent-Type: multipart/alternative\r\n\r\n--x\r\n",
		"a chase mail no amount": "From: Chase <no.reply.alerts@chase.com>\r\nSubject: Your statement\r\nContent-Type: text/plain\r\n\r\nMerchant\r\nSomewhere\r\n",
	} {
		got := Parse([]byte(raw))
		if got.Kind != alerts.KindUnread || got.Amount != "" || got.Merchant != "" {
			t.Fatalf("%s: Parse = %+v, want unread and nothing else", name, got)
		}
	}
}

func TestAnOverLongSubjectIsCutToTheFieldLimit(t *testing.T) {
	raw := "From: x@example.com\r\nSubject: " + strings.Repeat("é", 500) + "\r\n\r\nbody\r\n"
	got := Parse([]byte(raw))
	if n := len([]rune(got.Subject)); n != alerts.MaxFieldRunes {
		t.Fatalf("subject is %d runes, want %d", n, alerts.MaxFieldRunes)
	}
}

func TestTheAlertPostedHoldsOnlyTheFieldsTheBackendKeeps(t *testing.T) {
	order := Parse(fixture(t, "amazon-order.eml")).Alert()
	if order != (alerts.Alert{Kind: alerts.KindAmazon, Amount: "42.17", Merchant: "Amazon", When: "2026-10-20T23:46:12-04:00",
		OrderID: "111-0000000-0000000", Items: "2 Widgets, 1 Kitchen Gadgets"}) {
		t.Fatalf("amazon alert = %+v", order)
	}
	unread := Parse(fixture(t, "unknown.eml")).Alert()
	if unread != (alerts.Alert{Kind: alerts.KindUnread, Subject: "Your November statement is ready — view it online"}) {
		t.Fatalf("unread alert = %+v", unread)
	}
}

func TestAnAmazonAlertCarriesItsOrderNumberAndItems(t *testing.T) {
	order := Parse(fixture(t, "amazon-order.eml")).Alert()
	if !regexp.MustCompile(`^\d{3}-\d{7}-\d{7}$`).MatchString(order.OrderID) {
		t.Fatalf("Alert().OrderID = %q, want the mail's order number NNN-NNNNNNN-NNNNNNN", order.OrderID)
	}
	if order.Items == "" {
		t.Fatalf("Alert().Items is empty")
	}
	long := Facts{Kind: alerts.KindAmazon, OrderID: strings.Repeat("9", 500), Items: strings.Repeat("é", 500)}.Alert()
	if n := len([]rune(long.OrderID)); n != alerts.MaxFieldRunes {
		t.Errorf("order id is %d runes, want it cut to %d", n, alerts.MaxFieldRunes)
	}
	if n := len([]rune(long.Items)); n != alerts.MaxFieldRunes {
		t.Errorf("items are %d runes, want them cut to %d", n, alerts.MaxFieldRunes)
	}
}

// Every field of Facts is passed by Alert() or named here as left out on
// purpose, so a new field cannot be dropped without anyone deciding to.
var (
	factsPassedByAlert = map[string]bool{"Kind": true, "Amount": true, "Merchant": true, "Last4": true, "When": true, "Subject": true,
		"Code": true, "Link": true, "OrderID": true, "Items": true, "Memo": true}
	factsLeftOutOfAlert = map[string]bool{}
)

func TestEveryFactIsPassedByAlertOrNamedAsLeftOut(t *testing.T) {
	typ := reflect.TypeOf(Facts{})
	for i := 0; i < typ.NumField(); i++ {
		name := typ.Field(i).Name
		if factsPassedByAlert[name] == factsLeftOutOfAlert[name] {
			t.Errorf("Facts.%s is in neither list, or both: pass it in Alert() and add it to factsPassedByAlert, or name it as left out in factsLeftOutOfAlert and in the comment beside Alert()", name)
		}
	}
	for name := range factsPassedByAlert {
		if _, ok := typ.FieldByName(name); !ok {
			t.Errorf("factsPassedByAlert names %s, which Facts does not have", name)
		}
	}
	for name := range factsLeftOutOfAlert {
		if _, ok := typ.FieldByName(name); !ok {
			t.Errorf("factsLeftOutOfAlert names %s, which Facts does not have", name)
		}
	}
	// A field said to be passed must change the alert when it is set.
	for name := range factsPassedByAlert {
		f := Facts{Kind: alerts.KindCharge}
		fv := reflect.ValueOf(&f).Elem().FieldByName(name)
		fv.SetString("x")
		if f.Alert() == (Facts{Kind: alerts.KindCharge}).Alert() && name != "Kind" {
			t.Errorf("Facts.%s is listed as passed but setting it does not change Alert()", name)
		}
	}
}

// Every dollar amount in a fixture must be one of these made-up ones: the
// repo is public and a mail printed from a real inbox carries a real purchase.
var madeUpAmounts = map[string]bool{"0.00": true, "9.38": true, "187.53": true, "76.25": true, "42.17": true, "10.00": true, "25.00": true, "64.20": true, "1.00": true, "41.27": true}

func TestFixturesHoldOnlyMadeUpAmounts(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("testdata", "*.eml"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no fixtures found: %v", err)
	}
	amount := regexp.MustCompile(`\$[0-9][0-9,]*\.[0-9]{2}`)
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		// the decoded subject and text too: a body can be base64
		msg, err := mail.ReadMessage(bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw) + "\n" + decodeHeader(msg.Header.Get("Subject")) + "\n" +
			strings.Join(textLines(msg.Header.Get("Content-Type"), msg.Header.Get("Content-Transfer-Encoding"), msg.Body), "\n")
		for _, m := range amount.FindAllString(text, -1) {
			if !madeUpAmounts[strings.ReplaceAll(strings.TrimPrefix(m, "$"), ",", "")] {
				t.Errorf("%s holds an amount that is not a made-up one", f)
			}
		}
	}
}

// parseLogged is Parse with what it logs.
func parseLogged(t *testing.T, raw []byte) (Facts, string) {
	t.Helper()
	var buf bytes.Buffer
	out, flags := log.Writer(), log.Flags()
	log.SetOutput(&buf)
	log.SetFlags(0)
	t.Cleanup(func() { log.SetOutput(out); log.SetFlags(flags) })
	got := Parse(raw)
	return got, buf.String()
}

// A confirmation from google.com that still yields no link says in the log
// which check failed and the host of each link it turned down, so the next
// miss can be read; the log never holds a token or an address.
func TestAConfirmationWithNoLinkLogsWhichCheckFailedAndEachHost(t *testing.T) {
	secrets := []string{"MADE-UP", "someone", "gmail.com", "abcdefghijkl", "allmymind", "%5B", "://", "/mail/vf-%", "/mail/uf-%"}
	for _, tc := range []struct {
		name  string
		raw   []byte
		wants []string
	}{
		{"links on hosts not allowed", gmailConfirmMail("forwarding-noreply@google.com",
			"someone@gmail.com wants to forward to abcdefghijkl@alerts.allmymind.org",
			"https://evil.example/mail/vf-%5BMADE-UP-TOKEN%5D--y",
			"https://mail-settings.google.com/mail/uf-%5BMADE-UP-CANCEL%5D--y",
			"http://support.google.com/mail/bin/answer.py?answer=184973."),
			[]string{"alerts-mail: a Gmail forwarding confirmation from google.com gave no confirm link: links turned down: ",
				`"evil.example" (host not on the allow-list)`, `"mail-settings.google.com" (the cancel link)`,
				`"support.google.com" (not https)`}},
		{"a confirm link with more after it", gmailConfirmMail("forwarding-noreply@google.com",
			"https://mail-settings.google.com/mail/vf-%5BMADE-UP-TOKEN%5D--y?continue=x"),
			[]string{`"mail-settings.google.com" (not a token after /mail/vf-)`}},
		{"a confirm link too long", gmailConfirmMail("forwarding-noreply@google.com",
			"https://mail-settings.google.com/mail/vf-MADE-UP"+strings.Repeat("a", alerts.MaxLinkRunes)),
			[]string{`"mail-settings.google.com" (longer than 500 characters)`}},
		{"a link on another path", gmailConfirmMail("forwarding-noreply@google.com",
			"https://mail.google.com/accounts/MADE-UP"),
			[]string{`"mail.google.com" (path not /mail/vf-)`}},
		{"no link at all", gmailConfirmMail("forwarding-noreply@google.com", "someone@gmail.com wants to forward"),
			[]string{"gave no confirm link: no link in 1 lines"}},
		{"a sender not google.com", gmailConfirmMail("forwarding-noreply@example.com", confirmLink),
			[]string{`alerts-mail: a Gmail forwarding confirmation is unread: sender's domain "example.com", not google.com`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, logged := parseLogged(t, tc.raw)
			if got.Kind != alerts.KindUnread {
				t.Fatalf("Parse = %+v, want unread", got)
			}
			if strings.Count(logged, "\n") != 1 {
				t.Fatalf("logged %q, want one line", logged)
			}
			for _, want := range tc.wants {
				if !strings.Contains(logged, want) {
					t.Errorf("logged %q, want it to hold %q", logged, want)
				}
			}
			for _, secret := range secrets {
				if strings.Contains(logged, secret) {
					t.Errorf("logged %q, which holds %q", logged, secret)
				}
			}
		})
	}
}

// A confirmation read for its code alone still logs why it has no link.
func TestAConfirmationWithACodeButNoLinkLogsTheMiss(t *testing.T) {
	got, logged := parseLogged(t, gmailConfirmMail("forwarding-noreply@google.com",
		"Confirmation code: 123456789", "https://mail-settings.google.com/mail/uf-%5BMADE-UP-CANCEL%5D--y"))
	if got.Kind != alerts.KindForwardConfirm || got.Code != "123456789" || got.Link != "" {
		t.Fatalf("Parse = %+v, want forward-confirm with its code and no link", got)
	}
	if want := `gave no confirm link: links turned down: "mail-settings.google.com" (the cancel link)`; !strings.Contains(logged, want) || strings.Contains(logged, "MADE-UP") {
		t.Fatalf("logged %q, want it to hold %q and no token", logged, want)
	}
}

// A confirmation that is read with its link, and any other mail, logs nothing
// from the parse.
func TestOnlyAMissedConfirmationIsLogged(t *testing.T) {
	for _, file := range []string{"gmail-confirm-mail-settings.eml", "gmail-confirm.eml", "chase.eml", "unknown.eml"} {
		if _, logged := parseLogged(t, fixture(t, file)); logged != "" {
			t.Errorf("%s: logged %q, want nothing", file, logged)
		}
	}
}

// A mail that nearly fits a parser (its sender or its subject) but is filed
// unread says in the log which check failed, in one line; the line holds only
// fixed words and a sender's domain, never a token, an address, the subject,
// the body, an amount, a merchant or an account.
func TestAMailThatNearlyFitsAParserButIsUnreadLogsWhichCheckFailed(t *testing.T) {
	const head = "alerts-mail: a mail is unread; the checks that nearly fit it failed: "
	secrets := []string{"Grace", "Romans", "noreply", "x@", "@", "MADE-UP", "25.00", "9.38", "1234", "4321", "Sam Example", "SOMEONE", "ACME", "111-", "Widget", "Nov 1"}
	mailOf := func(from, subject string, body ...string) []byte {
		return []byte("From: x <" + from + ">\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\n" + strings.Join(body, "\r\n") + "\r\n")
	}
	for _, tc := range []struct {
		name string
		raw  []byte
		want string
	}{
		{"chase, no amount", mailOf("alerts@chase.com", "Your card", "Merchant ACME", "Account Prime Visa (...1234)"),
			"chase: no amount"},
		{"citi, no transaction subject", mailOf("alerts@citi.com", "Your statement", "Amount: $25.00", "Card Ending In 4321"),
			`citi: subject has no "transaction"`},
		{"citi, no amount", mailOf("alerts@citi.com", "A transaction was made", "Merchant ACME", "Card Ending In 4321"),
			"citi: no amount"},
		{"zelle, no payee", mailOf("pncalerts@pnc.com", "Your statement is ready", "Amount: $25.00", "From Account: x1234"),
			"pnc zelle-sent: no payee"},
		{"zelle, no amount", mailOf("pncalerts@pnc.com", "You sent a Zelle® payment to Sam Example", "From Account: x1234"),
			"pnc zelle-sent: no amount"},
		{"pnc, no deposit subject", mailOf("pncalerts@pnc.com", "Your statement is ready", "Amount: $25.00", "Account ending in: x1234"),
			`pnc deposit: subject has no "deposit"`},
		{"pnc deposit, no amount", mailOf("pncalerts@pnc.com", "A deposit was credited to your account.", "Deposit made by: SOMEONE", "Account ending in: x1234"),
			"pnc deposit: no amount"},
		{"target, no transaction sentence", mailOf("TargetCard.Services@mycirclecard.target.com", "Your Target Circle Card transaction exceeds $1.00", "For Target Circle Card ending in 2468"),
			"target: no transaction sentence"},
		{"target, another subject", mailOf("TargetCard.Services@mycirclecard.target.com", "Your Target Circle Card statement is ready", "For Target Circle Card ending in 2468"),
			"target: subject is not a transaction alert"},
		{"amazon, no order id", mailOf("auto-confirm@amazon.com", "Ordered: Widget", "Order # 12-34", "Grand Total: $25.00"),
			"amazon: no order number"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, logged := parseLogged(t, tc.raw)
			if got.Kind != alerts.KindUnread {
				t.Fatalf("Parse = %+v, want unread", got)
			}
			if strings.Count(logged, "\n") != 1 || !strings.HasPrefix(logged, head) {
				t.Fatalf("logged %q, want one line starting %q", logged, head)
			}
			if !strings.Contains(logged, tc.want) {
				t.Errorf("logged %q, want it to hold %q", logged, tc.want)
			}
			for _, secret := range secrets {
				if strings.Contains(logged[len(head):], secret) {
					t.Errorf("logged %q, which holds %q", logged, secret)
				}
			}
		})
	}
}

// A mail that is read, one no parser nearly fits, and a mail that one parser
// misses but another reads, log nothing of this kind.
func TestOnlyAMailThatNearlyFitsAndIsUnreadLogsAMiss(t *testing.T) {
	for _, file := range []string{"subsplash-notes.eml", "whiteplains-recording.eml", "chase.eml", "chase-amazon.eml", "citi.eml", "citi-costco.eml", "chase-gas-hold.eml", "citi-gas-hold.eml", "chase-gpay-hold.eml", "citi-gpay-hold.eml", "target.eml", "pnc-zelle-sent.eml", "pnc-deposit.eml", "amazon-order.eml", "unknown.eml"} {
		if _, logged := parseLogged(t, fixture(t, file)); logged != "" {
			t.Errorf("%s: logged %q, want nothing", file, logged)
		}
	}
	for name, raw := range map[string]string{
		"from nobody we read": "From: x <x@example.com>\r\nSubject: Hello\r\nContent-Type: text/plain\r\n\r\nAmount: $10.00\r\n",
		"not mail":            "not mail at all",
	} {
		if got, logged := parseLogged(t, []byte(raw)); got.Kind != alerts.KindUnread || logged != "" {
			t.Errorf("%s: Parse = %+v, logged %q, want unread and nothing logged", name, got, logged)
		}
	}
}

// ---- the White Plains service-recording mail --------------------------------

// The church's A/V mail (invented from the one it sends): the date is in the
// subject, and nothing else of the mail is kept.
func TestAWhitePlainsRecordingMailYieldsItsDateAndNothingElse(t *testing.T) {
	got := Parse(fixture(t, "whiteplains-recording.eml"))
	want := Facts{Kind: alerts.KindServiceRecording, When: "2026-11-01T00:00:00-04:00"}
	if got != want {
		t.Fatalf("Parse(whiteplains-recording.eml) =\n %+v\nwant\n %+v", got, want)
	}
	if alert := got.Alert(); alert != (alerts.Alert{Kind: "service-recording", When: "2026-11-01T00:00:00-04:00"}) {
		t.Fatalf("alert = %+v, want the kind and the date only", alert)
	}
}

// The same subject from anyone else, or another subject from the church's
// address, is unread with its subject only.
func TestAServiceRecordingSubjectFromAnotherSenderOrAnotherSubjectIsUnread(t *testing.T) {
	mailOf := func(from, subject string) string {
		return "From: x <" + from + ">\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\nDear Jonathan, Here is the audio and video from today's service.\r\n"
	}
	const subject = "White Plains: Recording of Service on 11/01/2026"
	for name, raw := range map[string]string{
		"another sender":       mailOf("someone@example.com", subject),
		"another gmail sender": mailOf("whiteplainsnac2@gmail.com", subject),
		"a lookalike domain":   mailOf("whiteplainsnac@notgmail.com", subject),
		"another subject":      mailOf("whiteplainsnac@gmail.com", "White Plains: Weekly newsletter"),
		"no date":              mailOf("whiteplainsnac@gmail.com", "White Plains: Recording of Service"),
		"an impossible date":   mailOf("whiteplainsnac@gmail.com", "White Plains: Recording of Service on 13/45/2026"),
	} {
		got := Parse([]byte(raw))
		if got.Kind != alerts.KindUnread || got.When != "" || got.Subject == "" {
			t.Errorf("%s: Parse = %+v, want unread with its subject only", name, got)
		}
	}
}

// A near miss says which check failed, in fixed words and no address.
func TestAServiceRecordingNearMissLogsTheCheckThatFailed(t *testing.T) {
	_, logged := parseLogged(t, []byte("From: x <someone@example.com>\r\nSubject: White Plains: Recording of Service on 11/01/2026\r\nContent-Type: text/plain\r\n\r\nHi\r\n"))
	if want := "service recording: sender is not the church's"; !strings.Contains(logged, want) {
		t.Errorf("logged %q, want it to hold %q", logged, want)
	}
	for _, secret := range []string{"someone", "example.com", "White Plains", "11/01/2026"} {
		if strings.Contains(logged, secret) {
			t.Errorf("logged %q, which holds %q", logged, secret)
		}
	}
	_, logged = parseLogged(t, []byte("From: White Plains <whiteplainsnac@gmail.com>\r\nSubject: White Plains: Newsletter\r\nContent-Type: text/plain\r\n\r\nHi\r\n"))
	if want := "service recording: subject is not Recording of Service on a date"; !strings.Contains(logged, want) {
		t.Errorf("logged %q, want it to hold %q", logged, want)
	}
}

// ---- no PDF is read --------------------------------------------------------

// The receiver reads no attachment, so it needs no PDF library: go.mod requires none.
func TestNoPDFLibraryIsRequired(t *testing.T) {
	mod, err := os.ReadFile(filepath.Join("..", "..", "go.mod"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(string(mod)), "pdf") {
		t.Fatalf("go.mod requires a PDF library:\n%s", mod)
	}
}

// An amazon.com mail that cancels an order, refunds it or confirms a return names an order number
// and a total, but is not a new order: it is read as unread, never as kind amazon (mw-6ww.148.10).
// The fixtures are shaped after amazon-order.eml, with an order number in each.
func TestAnAmazonCancellationRefundOrReturnMailIsNotAnOrder(t *testing.T) {
	for _, file := range []string{"amazon-cancelled.eml", "amazon-refund.eml", "amazon-return.eml"} {
		t.Run(file, func(t *testing.T) {
			got, logged := parseLogged(t, fixture(t, file))
			if got.Kind != alerts.KindUnread || got.Amount != "" || got.OrderID != "" {
				t.Fatalf("Parse(%s) = %+v, want unread with no amount and no order id", file, got)
			}
			if !strings.Contains(logged, "amazon: a cancellation, refund or return, not an order") {
				t.Errorf("logged %q, want it to say why", logged)
			}
		})
	}
}

// Only the words of a cancellation, refund or return in the subject or a heading turn an order away: an
// order or shipment whose item is called "Return Address Labels" is still an order.
func TestAnAmazonOrderOrShipmentNamingAReturnIsStillAnOrder(t *testing.T) {
	for name, tc := range map[string]struct{ subject, body string }{
		"an order for return labels":   {`Ordered: "Return Address Labels"`, "Order # 111-0000000-0000000"},
		"a shipment of a refund kit":   {`Shipped: "Refund Policy Poster" and 1 more item`, "Order # 111-0000000-0000000"},
		"a delivery of cancel buttons": {`Delivered: "Cancel Culture Buttons"`, "Order # 111-0000000-0000000"},
		"an order with a returns link": {`Ordered: Widget`, "Order # 111-0000000-0000000\r\nReturn or replace items\r\nGrand Total: $42.17"},
		"a subject-less order number":  {``, "Order # 111-0000000-0000000"},
	} {
		t.Run(name, func(t *testing.T) {
			raw := "From: Amazon.com <auto-confirm@amazon.com>\r\nSubject: " + tc.subject + "\r\nContent-Type: text/plain\r\n\r\n" + tc.body + "\r\n"
			if got := Parse([]byte(raw)); got.Kind != alerts.KindAmazon || got.OrderID != "111-0000000-0000000" {
				t.Fatalf("Parse = %+v, want an Amazon alert with its order id", got)
			}
		})
	}
}

// Sweep: every parser that takes its kind from the sender's domain is given a non-charge mail from that
// sender (a statement, a payment received, a security notice, a promotion), and none reads it as a charge,
// a Zelle payment or a deposit. subsplash.com and the Chase, Citi and PNC subjects are the checks.
func TestANonChargeMailFromABankOrChurchSenderIsUnread(t *testing.T) {
	mailOf := func(from, subject string, body ...string) []byte {
		return []byte("From: x <" + from + ">\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\n" + strings.Join(body, "\r\n") + "\r\n")
	}
	for name, raw := range map[string][]byte{
		"chase statement ready":     mailOf("no.reply.alerts@chase.com", "Your statement is ready", "Statement balance", "$123.45", "Amount", "$25.00", "Due Nov 20, 2026"),
		"chase payment received":    mailOf("no.reply.alerts@chase.com", "We received your payment", "Account", "Prime Visa (...1234)", "Amount", "$25.00"),
		"chase security notice":     mailOf("no.reply.alerts@chase.com", "Security alert: new sign-in", "Amount", "$0.00 limit", "Review your account"),
		"chase promotion":           mailOf("no.reply.alerts@chase.com", "Earn 5% back this month", "Amount", "$500.00", "Offer ends soon"),
		"citi statement ready":      mailOf("alerts@citi.com", "Your statement is ready", "Amount: $25.00", "Card Ending In 4321"),
		"citi promotion":            mailOf("alerts@citi.com", "A new offer for you", "Amount: $200.00", "Merchant ACME"),
		"citi security notice":      mailOf("alerts@citi.com", "Security notice: password changed", "Amount: $0.00", "Card Ending In 4321"),
		"pnc statement ready":       mailOf("pncalerts@pnc.com", "Your statement is ready", "Amount: $25.00", "From Account: x1234"),
		"pnc promotion":             mailOf("pncalerts@pnc.com", "A bonus for you", "Amount: $300.00", "Account ending in: x1234"),
		"pnc security notice":       mailOf("pncalerts@pnc.com", "Security notice: new device", "Amount: $0.00", "Account ending in: x1234"),
		"subsplash newsletter":      mailOf("noreply@mail.subsplash.com", "This week at church", "Sun, Nov 8, 2026"),
		"subsplash security notice": mailOf("noreply@mail.subsplash.com", "Your password was changed", "Date: Nov 8, 2026"),
	} {
		t.Run(name, func(t *testing.T) {
			if got := Parse(raw); got.Kind != alerts.KindUnread {
				t.Fatalf("Parse = %+v, want unread", got)
			}
		})
	}
}

// Target's alert is read by its sender (any target.com host, in any case) or, when the From is not Target's,
// by its subject; either way the body must say "A transaction of $x at <merchant> has been approved".
func TestATargetAlertIsReadWhateverTheCaseOfItsSenderAndWhoeverForwardedIt(t *testing.T) {
	mailOf := func(from, subject string, body ...string) []byte {
		return []byte("Date: Tue, 8 Dec 2026 10:14:00 -0500\r\nFrom: x <" + from + ">\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\n" + strings.Join(body, "\r\n") + "\r\n")
	}
	want := Facts{Kind: alerts.KindCharge, Amount: "41.27", Merchant: "EXAMPLE STORE 0001", Last4: "2468", When: "2026-12-08T10:14:00-05:00"}
	body := []string{"For Target Circle Card ending in 2468", "Hello PAT,", "A transaction of $41.27 at EXAMPLE STORE 0001 has been", "approved on your Target Circle(TM) Card."}
	for name, raw := range map[string][]byte{
		"upper-case sender":          mailOf("TARGETCARD.SERVICES@MYCIRCLECARD.TARGET.COM", "Your Target Circle Card transaction exceeds $1.00", body...),
		"a body on one line":         mailOf("targetcard.services@mycirclecard.target.com", "Your Target Circle Card transaction exceeds $5.00", "For Target Circle Card ending in 2468", "A transaction of $41.27 at EXAMPLE STORE 0001 has been approved on your Target Circle(TM) Card."),
		"forwarded, other From":      mailOf("pat@example.com", "Fwd: Your Target Circle Card transaction exceeds $1.00", body...),
		"another From, same subject": mailOf("pat@example.com", "Your Target Circle Card transaction exceeds $1", body...),
	} {
		t.Run(name, func(t *testing.T) {
			if got := Parse(raw); got != want {
				t.Fatalf("Parse =\n %+v\nwant\n %+v", got, want)
			}
		})
	}
}

// A Target mail that is not a transaction alert, or whose body does not say one, is unread with its subject only:
// a statement, a promotion, a security notice, an alert with no amount, and a mail of another sender whose subject
// is not Target's.
func TestAnUnrecognisedTargetMailIsUnreadWithItsSubjectOnly(t *testing.T) {
	mailOf := func(from, subject string, body ...string) []byte {
		return []byte("Date: Tue, 8 Dec 2026 10:14:00 -0500\r\nFrom: x <" + from + ">\r\nSubject: " + subject + "\r\nContent-Type: text/plain\r\n\r\n" + strings.Join(body, "\r\n") + "\r\n")
	}
	const sender = "TargetCard.Services@mycirclecard.target.com"
	for name, tc := range map[string]struct {
		raw     []byte
		subject string
	}{
		"statement ready":                 {mailOf(sender, "Your Target Circle Card statement is ready", "For Target Circle Card ending in 2468", "A transaction of $41.27 at EXAMPLE STORE 0001 has been approved on your Target Circle(TM) Card."), "Your Target Circle Card statement is ready"},
		"promotion":                       {mailOf("offers@target.com", "5% off this week", "A transaction of $41.27 at EXAMPLE STORE 0001 has been approved"), "5% off this week"},
		"security notice":                 {mailOf(sender, "Security alert: your password changed", "Amount $41.27"), "Security alert: your password changed"},
		"alert with no sentence":          {mailOf(sender, "Your Target Circle Card transaction exceeds $1.00", "For Target Circle Card ending in 2468", "Hello PAT,", "See your account."), "Your Target Circle Card transaction exceeds $1.00"},
		"alert with no amount":            {mailOf(sender, "Your Target Circle Card transaction exceeds $1.00", "A transaction of at EXAMPLE STORE 0001 has been approved on your Target Circle(TM) Card."), "Your Target Circle Card transaction exceeds $1.00"},
		"another sender, another subject": {mailOf("pat@example.com", "Lunch?", "A transaction of $41.27 at EXAMPLE STORE 0001 has been approved on your Target Circle(TM) Card."), "Lunch?"},
	} {
		t.Run(name, func(t *testing.T) {
			if got, want := Parse(tc.raw), (Facts{Kind: alerts.KindUnread, Subject: tc.subject}); got != want {
				t.Fatalf("Parse = %+v, want %+v", got, want)
			}
		})
	}
}
