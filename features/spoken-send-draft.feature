Feature: A spoken send leaves the box's words and their draft alone (mw-06ggew.31)

  Scenario: AC-1: words a later hold left in the box stay there and stay saved when an earlier hold's spoken send goes
    Given a channel's composer with "kept from the second hold" in the box, saved as its draft
    When the first hold's spoken send of "words of the first hold" goes
    Then the first hold's words are delivered
    And the box still reads "kept from the second hold"
    And the draft still holds "kept from the second hold"

  Scenario: AC-2: a send of the words in the box still drops their draft
    Given a channel's composer with "typed and sent" in the box, saved as its draft
    When the send of the box's words "typed and sent" goes
    Then the draft is gone

  Scenario: mw-06ggew.39 AC-1: a failed send puts its words above the other words in the box, and the draft follows
    Given a channel's composer with "kept from the second hold" in the box, saved as its draft
    And the phone will fail to keep the next message
    When the first hold's spoken send of "words of the first hold" goes
    Then the box reads "words of the first hold", a blank line, then "kept from the second hold"
    And the draft reads the same as the box

  Scenario: mw-06ggew.39 AC-2: a failed send of the words still in the box leaves them there once
    Given a channel's composer with "typed and sent" in the box, saved as its draft
    And the phone will fail to keep the next message
    When the send of the box's words "typed and sent" goes
    Then the box still reads "typed and sent"
    And the draft reads the same as the box

  Scenario: mw-06ggew.50 AC-2: a send that fails after he has left the screen keeps its words in the draft
    Given a channel's composer with "typed and sent" in the box, saved as its draft
    When he sends "typed and sent" and leaves the screen before it fails
    Then the draft holds "typed and sent"

  Scenario: mw-06ggew.50 AC-2: its words go above the ones kept in the draft since
    Given a channel's composer with "kept from the second hold" in the box, saved as its draft
    When he sends "words of the first hold" and leaves the screen before it fails
    Then the draft holds "words of the first hold", a blank line, then "kept from the second hold"

  Scenario: mw-06ggew.50: a composer open on the channel again shows the words above its own
    Given a channel's composer with "typed and sent" in the box, saved as its draft
    When he sends "typed and sent", leaves, opens the channel again, types "new words" and then it fails
    Then the box reads "typed and sent", a blank line, then "new words"
    And the draft reads the same as the box

  Scenario: mw-06ggew.50: a composer opened again that has not read its draft yet keeps both
    Given a channel's composer with "kept from the second hold" in the box, saved as its draft
    When he sends "words of the first hold", leaves, and it fails while the channel is opening again
    Then the box reads "words of the first hold", a blank line, then "kept from the second hold"
    And the draft reads the same as the box

  Scenario: mw-06ggew.50: a reply's words go into the reply's own draft
    Given a reply composer under "abc123" with "my reply" in the box, saved as its draft
    When he sends "my reply" and leaves the screen before it fails
    Then the draft of the reply under "abc123" holds "my reply"
    And the channel has no draft

  Scenario: mw-06ggew.50: after he has switched account the words stay in the account he sent from
    Given a channel's composer with "typed and sent" in the box, saved as its draft
    When he sends "typed and sent", leaves for another account, and then it fails
    Then the other account has no draft
    And the first account's draft holds "typed and sent"

  Scenario: mw-06ggew.49: a reply from a Needs card that fails after he has left goes into the thread's draft
    Given a Needs card for bead "mw-x" with "tell me more" typed as his reply
    When he sends it and leaves the screen before it fails
    Then the draft of the bead "mw-x" holds "tell me more"

  Scenario: mw-06ggew.157: words a hold hands back after he has left the screen go into the draft under what is there
    Given a channel's composer with "the old words" in the box, saved as its draft
    When he leaves the screen and then the hold hands the box back as "the old words and the new"
    Then the draft holds "the old words and the new"

  Scenario: mw-06ggew.157: a spoken send that goes after he has left keeps what he typed there since
    Given a channel's composer with "said aloud" in the box, saved as its draft
    When he leaves the screen, types "typed since" there, and then the spoken send of "said aloud" goes
    Then the draft holds "typed since"
