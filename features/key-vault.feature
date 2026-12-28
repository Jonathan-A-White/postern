Feature: The key vault

  Scenario: AC-1: generating a new key shows the recovery phrase once
    Given the key screen is opened
    When "Generate a new key" is chosen
    Then a 12-word recovery phrase is shown
    And a button to confirm the phrase has been written down is shown

  Scenario: AC-2: a fingerprint-capable phone wraps the key with the passkey
    Given a platform passkey with fingerprint unlock is available
    And the key screen is opened
    When a new key is generated and the phrase is confirmed
    Then the key is unlocked
    And the wrapped key is stored for unlock by fingerprint

  Scenario: AC-3: a phone without a fingerprint passkey falls back to the phrase
    Given no platform passkey is available
    And the key screen is opened
    When a new key is generated and the phrase is confirmed
    Then the key is unlocked
    And the wrapped key is stored for unlock by the recovery phrase

  Scenario: AC-4: the key restores on a new phone from the recovery phrase
    Given a fresh phone with no stored key
    When the recovery phrase from a previously generated key is entered to restore it
    Then the restored key matches the original key

  Scenario: AC-5: a capitalised, newline-trailed, double-spaced phrase still unlocks a phrase-wrapped key
    Given a phrase-wrapped vault exists from a previously generated key
    When the recovery phrase is typed with a capital first letter, a trailing newline and a double space and used to unlock
    Then the key is unlocked

  Scenario: AC-6: an unknown word in the recovery phrase is named in the error
    Given the key screen is opened
    When a phrase containing the word "Aple" is submitted to restore
    Then the error names "Aple" as not a word of the recovery list

  Scenario: AC-7: the locked screen names the recovery-phrase unlock mode
    Given a phrase-wrapped vault exists from a previously generated key
    When the key screen is reopened
    Then the locked screen says the key is wrapped by the recovery phrase

  Scenario: AC-8: the generated words are shown on one line and the Copy button copies exactly the twelve words
    Given the key screen is opened
    And a new key has been generated
    When "Copy the twelve words" is tapped
    Then the twelve words are shown on a single line with no line breaks
    And the clipboard holds exactly the twelve space-joined words

  Scenario: AC-9: a phrase pasted one word per line unlocks a phrase-wrapped key
    Given a phrase-wrapped vault exists from a previously generated key
    When the recovery phrase is typed one word per line and used to unlock
    Then the key is unlocked

  Scenario: AC-10: no platform passkey names the fallback as unavailable
    Given no platform passkey is available
    And the key screen is opened
    When a new key is generated and the phrase is confirmed
    Then the confirmation names the case as fingerprint unlock not available on this phone or browser
    And the locked screen on reopening names the same case

  Scenario: AC-11: a passkey created without PRF support names the fallback
    Given a platform passkey without PRF support is available
    And the key screen is opened
    When a new key is generated and the phrase is confirmed
    Then the confirmation names the case as the passkey being created but reporting no PRF support
    And the locked screen on reopening names the same case

  Scenario: AC-12: a passkey that reports PRF support but returns no secret names the fallback
    Given a platform passkey that reports PRF support but returns no secret is available
    And the key screen is opened
    When a new key is generated and the phrase is confirmed
    Then the confirmation names the case as the passkey returning no usable fingerprint secret
    And the locked screen on reopening names the same case

  Scenario: AC-13: a PRF-capable phone offers to unlock by fingerprint on reopening
    Given a platform passkey with fingerprint unlock is available
    And the key screen is opened
    When a new key is generated and the phrase is confirmed
    And the key screen is reopened
    Then the locked screen offers to unlock with your fingerprint

  Scenario: mw-tfne4.18 AC2: a dismissed fingerprint prompt on the key vault screen says "Unlock cancelled"
    Given a PRF-wrapped vault exists and the fingerprint prompt will be dismissed
    When "Unlock with your fingerprint" is tapped
    Then the error says "Unlock cancelled. Tap Unlock to try again."
    And the raw browser sentence and the w3.org link never appear
    And "Unlock with your fingerprint" is still offered

  Scenario: mw-06ggew.148 AC1: two taps on "Restore" save the key once and ask for one passkey
    Given the restore screen holds a recovery phrase on a fingerprint phone, and the save is held
    When "Restore" is tapped twice
    Then "Restore" and the phrase box are disabled
    And once the save is let go the key is unlocked, after one save and one passkey

  Scenario: mw-06ggew.148 AC2: two taps on "I've written it down" save the key once and ask for one passkey
    Given a new key is shown on a fingerprint phone, and the save is held
    When "I've written it down" is tapped twice
    Then "I've written it down" is disabled
    And once the save is let go the key is unlocked, after one save and one passkey

  Scenario: mw-06ggew.148 AC2: two taps on "Unlock" derive from the phrase once
    Given the phrase-locked screen holds the recovery phrase, and the derivation is held
    When "Unlock" is tapped twice
    Then "Unlock" and the phrase box are disabled
    And once the derivation is let go the key is unlocked, after one derivation

  Scenario: mw-06ggew.148 AC2: two taps on "Unlock with your fingerprint" ask for the fingerprint once
    Given the fingerprint-locked screen is open, and the fingerprint prompt is held
    When "Unlock with your fingerprint" is tapped twice
    Then "Unlock with your fingerprint" is disabled
    And once the prompt is answered the key is unlocked, after one prompt

  Scenario: mw-06ggew.148 AC3: a refused save leaves "Restore" live and the phrase in the box
    Given the restore screen holds a recovery phrase, and the phone refuses the first save
    When "Restore" is tapped and the save is refused
    Then the error says what the save said
    And "Restore" and the phrase box are live, with the phrase still in the box
    And a second tap on "Restore" unlocks the key

  Scenario: mw-06ggew.148 AC3: a refused save leaves "I've written it down" live
    Given a new key is shown, and the phone refuses the first save
    When "I've written it down" is tapped and the save is refused
    Then the error says what the save said
    And "I've written it down" is live again, and a second tap unlocks the key

  Scenario: mw-06ggew.148 AC3: a phrase with a wrong word leaves "Restore" live and the phrase in the box
    Given the restore screen holds a phrase containing the word "Aple"
    When "Restore" is tapped
    Then the error names "Aple" as not a word of the recovery list
    And "Restore" and the phrase box are live, with the phrase still in the box
    And correcting the phrase and tapping "Restore" again unlocks the key

  Scenario: mw-06ggew.148 AC3: a wrong word, then a wrong phrase, leave "Unlock" live
    Given the phrase-locked screen is open
    When a phrase containing the word "Aple" is used to unlock
    Then the error names "Aple" as not a word of the recovery list
    And "Unlock" and the phrase box are live, with the phrase still in the box
    When another valid phrase is used to unlock
    Then the error says that recovery phrase did not unlock the key
    And "Unlock" and the phrase box are still live, with the second phrase in the box

  Scenario: mw-06ggew.152 AC1: "Restore" still working stays disabled when the Key screen is opened again
    Given the restore screen holds a recovery phrase on a fingerprint phone, and the save is held
    When "Restore" is tapped, and the Key screen is left and opened again on the restore screen
    Then "Restore" and the phrase box are disabled, after one save and one passkey
    And once the save is let go they are live again, still after one save and one passkey

  Scenario: mw-06ggew.152 AC2: "I've written it down" still working leaves no second key work when the Key screen is opened again
    Given a new key is shown on a fingerprint phone, and the save is held
    When "I've written it down" is tapped, and the Key screen is left and opened again
    Then "I've written it down" on a newly generated key is disabled
    And "Restore" and the phrase box are disabled too, after one save and one passkey
    And once the save is let go "Restore" and the phrase box are live again

  Scenario: mw-06ggew.152 AC3: the unlocked Key screen says why the fingerprint was not used when it is opened again
    Given a key was stored on a phone with no passkey support
    When the Key screen is left and opened again while the key is unlocked
    Then the unlocked Key screen says fingerprint unlock was not used

  Scenario: mw-06ggew.152 AC4: a key kept by the fingerprint shows no line about the fingerprint not being used
    Given a key was stored on a fingerprint phone
    When the Key screen is left and opened again while the key is unlocked
    Then the unlocked Key screen has no line about fingerprint unlock not being used
