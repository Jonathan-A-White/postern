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
