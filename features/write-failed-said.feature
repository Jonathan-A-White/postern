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

  Scenario: mw-06ggew.97 AC-1: a refused notification switch is said on Me, and the switch shows what is stored
    Given the Me screen and a phone that holds the notification settings write
    When he turns on Alarms Quiet and the write fails
    Then Me says the change was not saved, with none of the error's words
    And the Alarms Quiet switch is off again

  Scenario: mw-06ggew.97 AC-2: a later tap of a notification switch stands when the earlier write is refused
    Given the Me screen and a phone that holds the notification settings write
    When he taps Alarms Quiet three times and only the first write fails
    Then the Alarms Quiet switch is still on

  Scenario: mw-06ggew.97 AC-1: a refused Reset to defaults is said on Me, and the switches show what is stored
    Given the Me screen with Alarms Quiet stored on and a phone that holds the reset
    When he taps Reset to defaults and the write fails
    Then Me says the change was not saved, with none of the error's words
    And the Alarms Quiet switch is on again

  Scenario: mw-06ggew.97 AC-1: a notification switch refused after he left Me is said in a toast
    Given the Me screen and a phone that holds the notification settings write
    When he turns on Alarms Quiet, leaves Me and the write fails
    Then one toast says the Alarms Quiet switch was not saved

  Scenario: mw-06ggew.97 AC-1: a refused reminder switch is said, and the switch shows what is stored
    Given the Reminders section and a phone that holds the reminder write
    When he turns off Sound and buzz and the write fails
    Then Reminders says the change was not saved, with none of the error's words
    And Sound and buzz is on again

  Scenario: mw-06ggew.97 AC-2: a later tap of a reminder switch stands when the earlier write is refused
    Given the Reminders section and a phone that holds the reminder write
    When he taps Sound and buzz three times and only the first write fails
    Then Sound and buzz is still off

  Scenario: mw-06ggew.97 AC-2: refused quiet hours go back to what is stored
    Given the Reminders section with quiet hours on and a phone that holds the reminder write
    When he moves the quiet hours to start at 20:00 and the write fails
    Then Reminders says the change was not saved, with none of the error's words
    And the quiet hours start where they were stored

  Scenario: mw-06ggew.97 AC-1: archiving the channel he is in, refused, is said in a toast
    Given the channel "garden" is open and a phone that holds the archive write
    When he archives the channel and the write fails
    Then one toast says "garden" was not saved, with none of the error's words

  Scenario: mw-06ggew.97 AC-1: archiving a channel from the list, refused, is said on the screen and in no toast
    Given the channel list with "garden" and a phone that holds the archive write
    When he archives "garden" from the list and the write fails
    Then the channel list says the change was not saved, with none of the error's words
    And no toast is shown

  Scenario: mw-06ggew.97 sweep: a draft the phone refuses to keep is said once
    Given a composer whose draft writes are refused
    When he types words and leaves the composer
    Then one toast says the draft was not saved

  Scenario: mw-06ggew.97 sweep: an Ideas only change the backend took is not called failed when the phone cannot keep it
    Given the Ideas only section, a backend that takes the change and a phone that cannot keep the answer
    When he turns Ideas only on for an hour
    Then the Ideas only State reads on
    And no failure is said about Ideas only

  Scenario: mw-06ggew.111 AC-1: an earlier look-up by id ending leaves a later one still busy
    Given Search and a backend that holds each look-up by id
    When he taps Open for one id, then for a second, and the first look-up ends
    Then the second id's Open is still busy
    When the second look-up ends
    Then Search says there is no bead of the second id, and its Open can be tapped

  Scenario: mw-06ggew.111 AC-1: an earlier look-up by id that ends late does not write over a later one's answer
    Given Search and a backend that holds each look-up by id
    When he taps Open for one id, then for a second, the second look-up ends and then the first
    Then Search still says there is no bead of the second id

  Scenario: mw-06ggew.109 AC-1: a revoke still in flight when he comes back to the Key screen keeps Revoke disabled
    Given a held licence on the Key screen and a backend that holds the revoke
    When he confirms the revoke, leaves the Key screen and comes back
    Then the row's Revoke is disabled and the row says it is revoking
    When the held revoke goes through
    Then the row shows revoked and has no Revoke

  Scenario: mw-06ggew.109 AC-1: a revoke that fails after he has come back leaves Revoke to be tapped again
    Given a held licence on the Key screen and a backend that holds the revoke
    When he confirms the revoke, leaves the Key screen and comes back
    And the held revoke fails
    Then the row's Revoke can be tapped again
    And one toast says the revoke failed for that holder

  Scenario: mw-06ggew.109 sweep: an issue still in flight when he comes back to the Key screen cannot be issued again
    Given the Issue a licence form and a chain that will take the issue later
    When he confirms the issue, leaves the Key screen, comes back and fills the form again
    Then the Issue button is disabled and says it is issuing
    When the held issue goes through
    Then the Issue button can be tapped and says Issue
    And the new licence is listed under Issued licences

  Scenario: mw-06ggew.115 AC-1: a refused "Trust it" on Me is said, and the offer to trust the key stays
    Given the Me screen offering a new Mayor key and a phone that cannot keep it
    When he taps Trust it
    Then the screen says the change was not saved, with none of the error's words
    And the new Mayor key is still offered

  Scenario: mw-06ggew.115 AC-1: a refused "Trust it" on Needs you is said, and the offer to trust the key stays
    Given Needs you offering a new Mayor key and a phone that cannot keep it
    When he taps Trust it
    Then the screen says the change was not saved, with none of the error's words
    And the new Mayor key is still offered

  Scenario: mw-06ggew.115 AC-2: an Ideas only answer the phone cannot keep is read the same by the section, the banner and the recorded words
    Given the Ideas only section, the banner and a waiting tap, with a phone that cannot keep the answer
    When he turns Ideas only on for an hour
    Then the section, the banner and the recorded words say the same end time
    And a message sent now is noted as recorded for after that time

  Scenario: mw-06ggew.115 AC-3: an answer the phone could not keep is not shown for a second key
    Given the Ideas only section, the banner and a waiting tap, with a phone that cannot keep the answer
    When he turns Ideas only on for an hour
    And a second key is unlocked with the backend out of reach
    Then neither the section, the banner nor the recorded words say Ideas only is on
    And a message sent now is not noted as recorded for later

  Scenario: mw-06ggew.115 AC-3: an answer the phone could not keep is not shown for a second account
    Given the Ideas only section, the banner and a waiting tap, with a phone that cannot keep the answer
    When he turns Ideas only on for an hour
    And he switches to a second account with the backend out of reach
    Then neither the section, the banner nor the recorded words say Ideas only is on
    And a message sent now is not noted as recorded for later

  Scenario: mw-06ggew.115 AC-3: an answer stored after the refusal is newer, and is the one shown
    Given the Ideas only section, the banner and a waiting tap, with a phone that cannot keep the answer
    When he turns Ideas only on for an hour
    And a newer answer that ends an hour later is stored
    Then the section, the banner and the recorded words say the newer end time

  Scenario: mw-06ggew.115 sweep: a refused "Mark all read" on Needs you is said, and the thread stays unread
    Given Needs you with an unread message and a phone that cannot mark it read
    When he taps Mark all read
    Then the screen says the change was not saved, with none of the error's words
    And the message is still unread

  Scenario: mw-06ggew.115 sweep: an Ideas only event the phone cannot keep is still shown
    Given the Ideas only section, the banner and a waiting tap, with a phone that cannot keep the answer
    When the stream says Ideas only is on for an hour
    Then the section, the banner and the recorded words say the same end time

  Scenario: mw-06ggew.110 AC-1: while an issue is in flight the holder field, Scan and Collection are disabled, and a failure leaves what he typed
    Given the Issue a licence form on a phone that can scan and a chain that holds the issue
    When he confirms the issue
    Then the holder field, Scan and Collection are disabled
    When the held issue fails
    Then the holder field, Scan and Collection can be used again
    And the holder field still holds what he typed

  Scenario: mw-06ggew.110: a camera left open is closed when the issue is confirmed
    Given the Issue a licence form with the camera open and a chain that holds the issue
    When he confirms the issue
    Then the camera is closed and Scan is disabled

  Scenario: mw-06ggew.110: coming back to the Key screen during an issue finds the holder field and Collection disabled
    Given the Issue a licence form and a chain that holds the issue
    When he confirms the issue, leaves the Key screen and comes back
    Then the holder field and Collection are disabled

  Scenario: mw-06ggew.118 AC-1: a look-up by id that succeeds after he has left Search does not open the bead
    Given Search in the app and a backend that holds each look-up by id
    When he taps Open for one id, leaves Search and the look-up finds the bead
    Then he stays where he went

  Scenario: mw-06ggew.118 AC-2: an earlier look-up by id that succeeds after a later Open does not open its bead
    Given Search in the app and a backend that holds each look-up by id
    When he taps Open for one id, then for a second, and the first look-up finds the bead
    Then he stays in Search and the second id's Open is still busy

  Scenario: mw-06ggew.118 AC-3: an id whose look-up is still running cannot be looked up again
    Given Search in the app and a backend that holds each look-up by id
    When he taps Open for one id, then for a second, clears the box and types the first again
    Then the first id's Open is disabled

  Scenario: mw-06ggew.123 AC-1: a mint still in flight when he comes back to the Key screen cannot be paid for again
    Given the Key screen offers a mint and the chain will take the mint later
    When he taps Mint, leaves the Key screen and comes back
    Then the Mint button is disabled and the screen says it is minting
    When the held mint goes through
    Then the screen shows the pending mint and offers no mint
    And the chain was asked to mint once

  Scenario: mw-06ggew.123 AC-1: a mint that fails after he has come back leaves Mint to be tapped again
    Given the Key screen offers a mint and the chain will take the mint later
    When he taps Mint, leaves the Key screen and comes back
    Then the Mint button is disabled and the screen says it is minting
    When the held mint fails
    Then the Mint button can be tapped again and the screen no longer says it is minting
    And one toast says the mint failed
    And the chain was asked to mint once

  Scenario: mw-06ggew.123 sweep: the mint offered beside an old licence is disabled the same way
    Given the Key screen with an old licence offers a mint and the chain will take the mint later
    When he taps Mint in postern, leaves the Key screen and comes back
    Then the Mint in postern button is disabled and the screen says it is minting

  Scenario: mw-06ggew.123 AC-2: an API only mark still saving when he comes back keeps that holder's switch disabled
    Given two held licences on the Key screen and a backend that holds the mark
    When he turns API only on for the first holder, leaves the Key screen and comes back
    Then the first holder's API only switch is disabled and the second holder's is not
    When the held mark is saved
    Then the first holder's switch shows API only and can be tapped

  Scenario: mw-06ggew.123 AC-2: an API only mark that fails after he has come back shows the old value
    Given two held licences on the Key screen and a backend that holds the mark
    When he turns API only on for the first holder, leaves the Key screen and comes back
    Then the first holder's API only switch is disabled and the second holder's is not
    When the held mark fails
    Then the first holder's switch shows the old value and can be tapped
    And one toast says the billing mark failed for the first holder

  Scenario: mw-06ggew.127 AC-1: a refused "Retry" on a refused row is said under the mark, and the buttons stay
    Given a refused row on the screen and a phone that cannot write the outbox
    When he taps Retry
    Then the mark says it was not saved, with none of the error's words
    And the buttons Retry and Discard are still there
    And no toast is shown

  Scenario: mw-06ggew.127 AC-1: a refused "Discard" on a refused row is said under the mark, and the buttons stay
    Given a refused row on the screen and a phone that cannot write the outbox
    When he taps Discard
    Then the mark says it was not saved, with none of the error's words
    And the buttons Retry and Discard are still there
    And no toast is shown

  Scenario: mw-06ggew.127 AC-1: a refused "Retry now" on a pending row is said under the mark, and the buttons stay
    Given a pending row on the screen with its why open and a phone that cannot write the outbox
    When he taps Retry now
    Then the mark says it was not saved, with none of the error's words
    And the buttons Retry now and Discard are still there
    And no toast is shown

  Scenario: mw-06ggew.127 AC-1: a refused "Discard" on a pending row is said under the mark, and the buttons stay
    Given a pending row on the screen with its why open and a phone that cannot write the outbox
    When he taps Discard
    Then the mark says it was not saved, with none of the error's words
    And the buttons Retry now and Discard are still there
    And no toast is shown

  Scenario: mw-06ggew.127 AC-2: a second "Retry" on a refused row that is written takes the words away
    Given a refused row on the screen and a phone that cannot write the outbox once
    When he taps Retry
    And he taps Retry again
    Then the mark no longer says it was not saved
    And the row waits to be sent again

  Scenario: mw-06ggew.127 AC-2: a second "Discard" on a refused row that is written takes the words away
    Given a refused row on the screen and a phone that cannot write the outbox once
    When he taps Discard
    And he taps Discard again
    Then the mark no longer says it was not saved
    And the row is forgotten

  Scenario: mw-06ggew.127 AC-2: a second "Retry now" on a pending row that is written takes the words away
    Given a pending row on the screen with its why open and a phone that cannot write the outbox once
    When he taps Retry now
    And he taps Retry now again
    Then the mark no longer says it was not saved
    And the row is put back as untried

  Scenario: mw-06ggew.127 AC-2: a second "Discard" on a pending row that is written takes the words away
    Given a pending row on the screen with its why open and a phone that cannot write the outbox once
    When he taps Discard
    And he taps Discard again
    Then the mark no longer says it was not saved
    And the row is forgotten

  Scenario: mw-06ggew.127 sweep: a "Discard" refused after the mark is gone is said in a toast
    Given a refused row on the screen and a phone that holds the outbox remove
    When he taps Discard, the mark goes and the write fails
    Then one toast says the unsent item was not saved

  Scenario: mw-06ggew.133 AC-1: while a reply on a Needs you card is being sent its box and Send are disabled, and once gone the box is closed and empty
    Given a Needs you card with "Reply" opened and a phone that holds the send
    When he types a reply and taps Send
    Then the box "Your reply" and Send are disabled
    When the send goes through
    Then the reply box is closed, and empty when he opens it again

  Scenario: mw-06ggew.133 AC-1: while an answer in words is being sent its box and Send are disabled, and once gone the box is closed
    Given a Needs you question with "Answer in words" opened and a phone that holds the send
    When he types a reply and taps Send
    Then the box "Your reply" and Send are disabled
    When the send goes through
    Then the reply box is closed and the card says he answered

  Scenario: mw-06ggew.133 AC-2: a reply that is refused leaves the box enabled, with his words and the cursor in it
    Given a Needs you card with "Reply" opened and a phone that holds the send
    When he types a reply and taps Send
    And the keyboard closes and the send is refused
    Then the box "Your reply" is enabled, holds his words and has the focus

  Scenario: mw-06ggew.133 AC-2: an answer in words that is refused leaves the box enabled, with his words and the cursor in it
    Given a Needs you question with "Answer in words" opened and a phone that holds the send
    When he types a reply and taps Send
    And the keyboard closes and the send is refused
    Then the box "Your reply" is enabled, holds his words and has the focus

  Scenario: mw-06ggew.133 AC-3: while a filter is being saved the name box and Save are disabled, and it is saved once
    Given a filter is being named and the settings write is held
    When he names it "mine" and taps Save twice
    Then the box "Filter name" and Save are disabled
    When the save goes through
    Then it was saved once and the naming box is closed

  Scenario: mw-06ggew.133 AC-3: a refused save of a filter leaves the name, says why and puts the cursor back
    Given a filter is being named and the settings write is held
    When he names it "mine" and taps Save twice
    And the keyboard closes and the save is refused
    Then the box "Filter name" is enabled, holds "mine" and has the focus
    And the filter bar says why it was not saved

  Scenario: mw-06ggew.154 AC-2: a Release on a Needs you card that the phone refuses to write is said as not saved, with none of the error's words
    Given a Needs you approve card and a phone that cannot write the outbox
    When he taps Release
    Then one toast says the change was not saved, with none of the error's words
    And nothing waits in the outbox
    And the Release button can be tapped again
