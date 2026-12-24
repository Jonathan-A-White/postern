Feature: Postern keeps what he is typing, on the phone only (mw-gq6.250)

  Scenario: mw-gq6.250: typing saves a draft once he pauses
    Given the "general" composer is open and empty
    When he types "half a thought" and pauses for 500 ms
    Then the draft stored for "general" is "half a thought"

  Scenario: mw-gq6.250: a second keystroke inside the window saves once
    Given the "general" composer is open and empty
    When he types "half" and then "half a thought" within the window and pauses
    Then the draft was written once and holds "half a thought"

  Scenario: mw-gq6.250: the draft comes back when the composer opens again
    Given the "general" composer is open and empty
    When he types "half a thought" and pauses for 500 ms
    And the composer is closed and opened again
    Then the composer holds "half a thought"

  Scenario: mw-gq6.250: leaving inside the window still keeps the words
    Given the "general" composer is open and empty
    When he types "quick words" and the composer is closed at once
    And the composer is opened again
    Then the composer holds "quick words"

  Scenario: mw-gq6.250: Send clears the draft
    Given the "general" composer is open and empty
    When he types "half a thought" and pauses for 500 ms
    And he taps Send
    Then no draft is stored for "general"
    And the composer is empty

  Scenario: mw-gq6.250: an empty composer removes the draft
    Given the "general" composer is open and empty
    When he types "half a thought" and pauses for 500 ms
    And he clears the box and pauses for 500 ms
    Then no draft is stored for "general"

  Scenario: mw-gq6.250: a draft for one channel does not show in another
    Given the "general" composer is open and empty
    When he types "half a thought" and pauses for 500 ms
    And the composer is closed and the "topic:ideas" composer is opened
    Then the composer is empty

  Scenario: mw-gq6.250: a reply has its own draft apart from its channel
    Given the "general" composer is open and empty
    When he types "half a thought" and pauses for 500 ms
    And the composer is closed and a reply composer under "abc123" is opened
    Then the composer is empty

  Scenario: mw-f758y.41 AC-2: two channels keep two unsent texts across a close and reopen
    Given the "topic:one" composer is open and empty
    When he types "first words" and pauses for 500 ms
    And the composer is closed and the "topic:two" composer is opened
    And he then types "second words" and pauses for 500 ms
    And the app is closed and opened again on the "topic:one" channel
    Then the composer holds "first words"
    When the composer is closed and the "topic:two" channel is opened again
    Then the composer then holds "second words"

  Scenario: mw-06ggew.49 AC-1: shared text that arrives before the saved draft is read goes under it
    Given a draft "half a thought" saved for "general" and "from another app" shared in
    When the composer opens and the share arrives before the draft is read
    Then the composer holds "half a thought", a blank line, then "from another app"
    And the draft stored for "general" holds "half a thought", a blank line, then "from another app"

  Scenario: mw-06ggew.49 AC-1: shared text that arrives after the saved draft goes under it
    Given a draft "half a thought" saved for "general" and "from another app" shared in
    When the composer opens and the draft is read before the share arrives
    Then the composer holds "half a thought", a blank line, then "from another app"
    And the draft stored for "general" holds "half a thought", a blank line, then "from another app"

  Scenario: mw-06ggew.49 AC-1: shared text that is the saved draft already is there once
    Given a draft "half a thought" saved for "general" and "half a thought" shared in
    When the composer opens and the share arrives before the draft is read
    Then the composer holds "half a thought"

  Scenario: mw-06ggew.49 AC-3: a prefill still wins over the saved draft
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    Then the composer holds "/name "

  Scenario: mw-06ggew.56 AC-1: an untouched prefill leaves the saved draft as it was
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he touches nothing and leaves
    Then the draft stored for "general" is still "half a thought"

  Scenario: mw-06ggew.56 AC-2: a changed prefill is kept when he leaves inside the half second
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he changes it to "/name the back door" and leaves at once
    Then the draft stored for "general" is still "/name the back door"

  Scenario: mw-06ggew.56 AC-3: words typed just before an account switch stay in the account they were typed in
    Given the composer of account 1 is open and a second account is on the phone
    When he types "for the first account" and switches account inside the half second
    Then the draft stored for "general" in account 1 is "for the first account"
    And the second account has no draft for "general"

  Scenario: mw-06ggew.68 AC-1: emptying a prefilled box leaves the saved draft he was never shown
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he empties the box and leaves
    Then the draft stored for "general" is still "half a thought"
    When the composer is opened again with no prefill
    Then the composer holds "half a thought"

  Scenario: mw-06ggew.68 AC-2: his own words over a prefill are his draft, and emptying them removes it
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he types "my own words" over it and pauses for 500 ms
    Then the draft stored for "general" is still "my own words"
    When he empties the box and leaves
    Then no draft is stored for "general"

  Scenario: mw-06ggew.68: sending an untouched prefill leaves the saved draft he was never shown
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he sends it as it is and leaves
    Then the draft stored for "general" is still "half a thought"

  Scenario: mw-06ggew.68 AC-3: a send after an account switch clears the draft of the account the composer was opened in
    Given the composer of account 1 holds the draft "for the first account"
    And the second account has a draft "for the second account" for "general"
    When he switches to the second account and taps Send in the same composer
    Then account 1 has no draft for "general"
    And the draft stored for "general" in the second account is "for the second account"

  Scenario: mw-06ggew.82 AC-1: after an untouched prompt is sent the saved draft comes into the box
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he sends the prompt as it is
    Then the composer holds "half a thought"
    When he types " and more" after it, pauses for 500 ms and leaves
    Then the draft stored for "general" is still "half a thought and more"

  Scenario: mw-06ggew.82 AC-2: an untouched prompt that fails to send comes back above the saved draft
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And he sends the prompt as it is and the send fails
    Then the composer holds "/name", a blank line, then "half a thought"
    And he leaves and the draft stored for "general" holds "/name", a blank line, then "half a thought"

  Scenario: mw-06ggew.82 AC-3: an earlier send that fails goes into the saved draft, not onto the untouched prompt
    Given a draft "half a thought" saved for "general"
    When the composer opens with "/name " already in the box
    And a send of "said before" from before fails
    Then the composer holds "/name "
    And he leaves and the draft stored for "general" holds "said before", a blank line, then "half a thought"

  Scenario: mw-06ggew.82 AC-4: words shared into a prompt leave the saved draft stored
    Given a draft "half a thought" saved for "general"
    When "from another app" is shared into a composer opening with "/name " already in the box
    Then the composer holds "/name", a blank line, then "from another app"
    And he leaves and the draft stored for "general" holds "half a thought", a blank line, then "from another app"

  Scenario: mw-06ggew.82: sending a prompt with shared words leaves the saved draft without them
    Given a draft "half a thought" saved for "general"
    When "from another app" is shared into a composer opening with "/name " already in the box
    And he pauses and then sends the prompt as it is
    Then the composer holds "half a thought"
    When he leaves
    Then the draft stored for "general" is still "half a thought"
