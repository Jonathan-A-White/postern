Feature: A send goes although the phone refuses a read it makes on the way (mw-06ggew.168)

  Scenario: mw-06ggew.168 AC-1: a refused read of the Ideas only note does not stop a message
    Given a Needs you card on an unlocked phone that cannot read its accounts
    When he replies "On it" from the card
    Then he is told it was sent to the Mayor, with none of the database's words
    And the message "On it" is queued once, with no recorded note
    And the refusal is logged without his words

  Scenario: mw-06ggew.168 AC-2: a refused read of the thread does not stop an answer
    Given a question card on an unlocked phone that cannot read the card's thread
    When he taps the answer "A: Ship it"
    Then he is told it was answered, with none of the database's words
    And the answer "A: Ship it" is queued once, naming no card
    And the refusal is logged without his words

  Scenario: mw-06ggew.168 AC-3: a refused read of the view does not stop an action
    Given an approval card on an unlocked phone that cannot read its view
    When he taps "A: Release it" on the card
    Then he is told it was released, with none of the database's words
    And the release is queued once, with no view seq
