Feature: On a passkey phone his fingerprint approves a step for his hands (mw-ev7oyy.41)

  Scenario: mw-ev7oyy.41 AC-1: one tap on Approve and run asks for the fingerprint, and a good one sends the signed approval
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    When "Approve and run" is tapped
    Then the fingerprint is asked for once and there is no "Confirm and run" box
    And a run action for the step is delivered, signed by his key

  Scenario: mw-ev7oyy.41 AC-2: a cancelled fingerprint sends nothing and says so on the step
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    And the fingerprint will be cancelled
    When "Approve and run" is tapped
    Then nothing is delivered
    And the step says "Fingerprint cancelled. Nothing was sent."
    And the step still offers "Approve and run"

  Scenario: mw-ev7oyy.41 AC-3: a phrase-wrapped key still shows the Confirm and run box
    Given a phrase-wrapped key, unlocked, and a step for his hands not yet run
    When "Approve and run" is tapped
    Then the step offers "Confirm and run" and nothing is delivered yet
    And tapping "Confirm and run" delivers a run action for the step

  Scenario: mw-06ggew.143 AC-1: a step approved still says so when its screen is left and opened again
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    And he has approved the step from the Needs card
    When he leaves the Needs card and opens it again
    Then the step says "approved, running…" and offers no run button

  Scenario: mw-06ggew.143 AC-1: the bead's page knows of a tap on the Needs card
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    And he has approved the step from the Needs card
    When he opens the step on the bead's page
    Then the step says "approved, running…" and offers no run button

  Scenario: mw-06ggew.143 AC-1: an approval still being sent cannot be sent twice
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    And he has tapped "Approve and run" and the approval is still being sent
    When he leaves the Needs card and opens it again
    Then no run button can be tapped and one approval has been sent
    And when the send is through the step says "approved, running…"

  Scenario: mw-06ggew.143 AC-2: a failed run newer than the approval offers the step again
    Given a passkey-wrapped key, unlocked, and a step that failed before
    And he has approved the step from the Needs card
    And he leaves the Needs card and opens it again, where it says "approved, running…"
    When a newer run of the step is told, failed
    Then "Approve and run again" is offered

  Scenario: mw-06ggew.143 AC-2: a send that failed after he left offers the step again
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    And he has tapped "Approve and run" and the approval is still being sent
    And he leaves the Needs card and opens it again, where no run button can be tapped
    When the send fails
    Then "Approve and run" is offered
    And a toast says the send failed

  Scenario: mw-06ggew.143 AC-2: an approval with no answer is offered again once mw would refuse it
    Given a passkey-wrapped key, unlocked, and a step for his hands not yet run
    And the clock is the test's
    And he has approved the step from the Needs card
    And he leaves the Needs card and opens it again, where it says "approved, running…"
    When 5 minutes pass with no answer
    Then "Approve and run" is offered
