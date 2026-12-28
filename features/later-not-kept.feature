Feature: A ring's Later that can be neither sent nor kept is said (mw-06ggew.155)

  Scenario: mw-06ggew.155 AC-1: a Later that fails to send and that the phone will not keep is said once
    Given Postern is open and unlocked, the Later cannot be sent and the phone will not keep it
    When he taps Later on a ring
    Then NOT_SAVED is shown once

  Scenario: mw-06ggew.155 AC-2: a Later of another account that its store refuses is said once
    Given Postern is open and unlocked and the phone will not keep a Later
    When he taps Later on a ring of another account
    Then NOT_SAVED is shown once
    And nothing was sent

  Scenario: mw-06ggew.155 AC-3: one waiting Later that is neither sent nor kept does not lose the others
    Given three Laters wait and the first can be neither sent nor kept
    When Postern is opened and unlocked
    Then the other two are sent, once each
    And NOT_SAVED is shown once
