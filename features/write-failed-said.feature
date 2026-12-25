Feature: A write that fails is said, on its screen while it is open and in a toast once he has left (mw-06ggew.77)

  Scenario: mw-06ggew.77 AC-1: a revoke that fails after the Key screen closed is said in a toast
    Given a held licence on the Key screen and a backend that holds the revoke
    When he confirms the revoke, leaves the Key screen and the revoke fails
    Then one toast says the revoke failed for that holder
    And the toast holds no key

  Scenario: mw-06ggew.77 AC-1: a revoke that fails with the Key screen open is said on the screen and in no toast
    Given a held licence on the Key screen and a backend that holds the revoke
    When he confirms the revoke and the revoke fails
    Then the Key screen says why the revoke failed
    And no toast is shown

  Scenario: mw-06ggew.77 AC-1: an issue that fails after the Key screen closed is said in a toast
    Given the Issue a licence form and a chain that holds the issue
    When he confirms the issue, leaves the Key screen and the issue fails
    Then one toast says the issue failed for that holder
    And the toast holds no key

  Scenario: mw-06ggew.77 AC-1: an issue that fails with the Key screen open is said on the screen and in no toast
    Given the Issue a licence form and a chain that holds the issue
    When he confirms the issue and the issue fails
    Then the Key screen says why the issue failed
    And no toast is shown

  Scenario: mw-06ggew.77 AC-1: a licence that was issued, with only its date not kept, is not called a failed issue once he has left
    Given the Issue a licence form, a chain that holds the issue and a phone that cannot keep its date
    When he confirms the issue, leaves the Key screen and the issue goes through
    Then no toast is shown

  Scenario: mw-06ggew.77 AC-1: a billing mark that fails after the Key screen closed is said in a toast
    Given a held licence on the Key screen and a backend that holds the billing mark
    When he turns on API only, leaves the Key screen and the mark fails
    Then one toast says the billing mark failed for that holder
    And the toast holds no key

  Scenario: mw-06ggew.77 AC-1: a billing mark that fails with the Key screen open is said on the screen and in no toast
    Given a held licence on the Key screen and a backend that holds the billing mark
    When he turns on API only and the mark fails
    Then the Key screen says the billing mark was not saved
    And no toast is shown

  Scenario: mw-06ggew.77 AC-2: a mint that fails after he has left the Key screen is said in a toast
    Given the Key screen offers a mint and the chain holds it
    When he taps Mint, leaves the Key screen and the mint fails
    Then one toast says the mint failed

  Scenario: mw-06ggew.77 AC-2: a mint that fails with the Key screen open is said on the screen and in no toast
    Given the Key screen offers a mint and the chain holds it
    When he taps Mint and the mint fails
    Then the Key screen says why the mint failed
    And no toast is shown

  Scenario: mw-06ggew.77 AC-3: a refused save of a filter is said beside the box, which keeps the name
    Given a filter is being named and the settings write is refused
    When he saves the filter as "mine"
    Then the filter bar says the filter was not saved
    And the box still holds "mine"

  Scenario: mw-06ggew.77 AC-3: a refused save of a filter that fails after he has left is said in a toast
    Given a filter is being named and the settings write is held
    When he saves the filter as "mine", leaves the filter bar and the write fails
    Then one toast says the filter "mine" was not saved

  Scenario: mw-06ggew.77 AC-3: a refused delete of a filter is said in a toast and the filter stays
    Given a saved filter "mine" is listed in Search and the settings write is refused
    When he deletes the filter "mine"
    Then one toast says the filter "mine" was not deleted
    And the filter "mine" is still listed

  Scenario: mw-06ggew.77 AC-4: an attachment save that fails after the thread closed is said in a toast
    Given a thread with a file "report.pdf" whose bytes the backend holds back
    When he taps Save, leaves the thread and the file fails to load
    Then one toast says saving "report.pdf" failed

  Scenario: mw-06ggew.77 AC-4: an attachment save that fails with the thread open is said in the thread and in no toast
    Given a thread with a file "report.pdf" whose bytes the backend holds back
    When he taps Save and the file fails to load
    Then the thread says the file could not be loaded
    And no toast is shown

  Scenario: mw-06ggew.77 sweep: a new key that fails to be kept after he has left the Key screen is said in a toast
    Given a new key's words are shown and the vault write is held
    When he confirms the words, leaves the Key screen and the write fails
    Then one toast says the key was not saved

  Scenario: mw-06ggew.77 sweep: a restored key that fails to be kept after he has left the Key screen is said in a toast
    Given a recovery phrase is typed to restore and the vault write is held
    When he taps Restore, leaves the Key screen and the write fails
    Then one toast says the key was not saved

  Scenario: mw-06ggew.98 AC-1: a licence that was issued, with only its date not kept, is said as issued on the open screen, with its txid
    Given the Issue a licence form, a chain that takes the issue and a phone that cannot keep its date
    When he confirms the issue with the Key screen open
    Then the Key screen says the licence was issued and shows its txid
    And no failure is said

  Scenario: mw-06ggew.99 AC-1: while one row's revoke is in flight the other row's Revoke waits, and its failure is said on its own row
    Given two held licences on the Key screen and a backend that holds the revoke
    When he confirms the revoke on the first row
    Then the second row's Revoke is disabled
    When he taps Revoke on the second row and the first row's revoke fails
    Then the first row says why the revoke failed
    And the second row's Revoke can be tapped
    And no toast is shown

  Scenario: mw-06ggew.99 AC-2: two billing marks run side by side, and each row says what is its own
    Given two held licences on the Key screen and a backend that holds each billing mark
    When he turns on API only on the first row and then on the second, and the first mark fails
    Then the first row says the billing mark was not saved
    And the second row's switch is still disabled and says it is saving
    When the second row's mark is saved
    Then the second row's switch can be tapped again and shows API only
    And the first row still says its billing mark was not saved

  Scenario: mw-06ggew.99 AC-2: a failed billing mark stays on its row when the other row's switch is tapped
    Given two held licences on the Key screen and a backend that holds each billing mark
    When the first row's mark fails and then he turns on API only on the second row
    Then the first row still says its billing mark was not saved
