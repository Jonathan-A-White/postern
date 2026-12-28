Feature: Lock now says so when the phone could not forget the key (mw-06ggew.146, mw-06ggew.150)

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

  Scenario: mw-06ggew.146: once the Me screen is gone, no toast says it and the line is held
    Given the Me screen is open, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now and the Me screen closes before the phone answers
    Then no toast says it, and the line is still held to be shown

  Scenario: mw-06ggew.150 AC-1: a Lock the phone refuses is still said on the Unlock door after 15 s, and not toasted
    Given Postern is open on Me, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now in the app
    Then the Unlock door says the phone could not forget the key, and no toast does
    When 15 seconds pass
    Then the Unlock door still says it, and no toast does

  Scenario: mw-06ggew.150: a try at the door that fails does not take the line away
    Given Postern is open on Me, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now in the app
    And he tries words that are not his recovery phrase
    Then the door says why the try failed and still says the key was not forgotten

  Scenario: mw-06ggew.150 AC-2: after he unlocks, a Lock that is written leaves no such line on the door
    Given Postern is open on Me, unlocked, on a phone that refuses to delete the kept key
    When he taps Lock now in the app
    And he unlocks at the door with his recovery phrase
    And the phone deletes again and he taps Lock now in the app
    Then the Unlock door has no line about the key and no toast says it
