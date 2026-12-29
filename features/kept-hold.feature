Feature: Words said in a hold the screen cuts off reach the draft (mw-06ggew.173)

  Scenario: mw-06ggew.173 AC-2: words heard in a hold cut off when the screen goes are in that thread's draft, once, and not sent
    Given the composer of thread "mw-a" is open, and thread "mw-b" has the draft "words for the other thread"
    And he holds the bar until some words are heard
    When the screen goes away while he is still holding
    And he opens thread "mw-a" again
    Then the box reads the words he said, once
    And the draft of thread "mw-a" is those words
    And nothing was sent
    And the draft of thread "mw-b" still reads "words for the other thread"

  Scenario: mw-06ggew.173: words of a cut-off hold go after the words the box was given mid-hold
    Given the composer of thread "mw-a" is open
    And he holds the bar until some words are heard
    And an earlier send of "said before" fails while he holds
    When the screen goes away while he is still holding
    And he opens thread "mw-a" again
    Then the box reads "said before" and then the words he said, once
    And nothing was sent

  Scenario: mw-06ggew.173: the same thread's box put up again mid-hold shows the words
    Given the composer of thread "mw-a" is open
    And he holds the bar until some words are heard
    When the screen is put up again on the same thread while he is still holding
    Then the box reads the words he said, once
    And the draft of thread "mw-a" is those words
    And nothing was sent

  Scenario: mw-06ggew.173 AC-3: a hold cut off with no words heard leaves no draft where there was none
    Given the composer of thread "mw-a" is open
    And he holds the bar and nothing is heard yet
    When the screen goes away while he is still holding
    And he opens thread "mw-a" again
    Then the box is empty
    And thread "mw-a" has no draft
    And nothing was sent

  Scenario: mw-06ggew.173 AC-3: a hold cut off with no words heard leaves the draft as it was
    Given the composer of thread "mw-a" is open
    And he holds the bar and nothing is heard yet
    And an earlier send of "said before" fails while he holds
    When the screen goes away while he is still holding
    And he opens thread "mw-a" again
    Then the box reads "said before"
    And the draft of thread "mw-a" is "said before"
    And nothing was sent
