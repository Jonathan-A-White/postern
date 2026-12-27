Feature: Lock now says so when the phone could not forget the key (mw-06ggew.146)

  Scenario: mw-06ggew.146 AC-2: a Lock the phone refuses still locks, and says the key was not forgotten
    Given the Me screen is open, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now
    Then State reads Locked
    And one alert says the phone could not forget the key, with none of the error's words

  Scenario: mw-06ggew.146 AC-2: a Lock that is written shows no line
    Given the Me screen is open and unlocked
    When he taps Lock now and the kept key is deleted
    Then State reads Locked
    And no alert and no toast is shown

  Scenario: mw-06ggew.146: the line goes away when he unlocks, and a Lock that is written brings none back
    Given the Me screen is open, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now
    And he unlocks again
    Then no alert and no toast is shown
    When the phone deletes again and he taps Lock now and the kept key is deleted
    Then State reads Locked
    And no alert and no toast is shown

  Scenario: mw-06ggew.146: once the Me screen is gone, a toast says it
    Given the Me screen is open, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now and the Me screen closes before the phone answers
    Then one toast says the phone could not forget the key, with none of the error's words
