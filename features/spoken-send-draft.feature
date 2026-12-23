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
