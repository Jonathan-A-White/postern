Feature: The bottom menu stays on every screen (mw-tbx1n.12)

  Scenario: mw-tbx1n.12: a bead's page on a phone still has the six places along the bottom, under its composer
    Given a phone 390 px wide and a view with a bead
    When the bead's page opens inside the shell
    Then the bottom menu offers "Needs you", "To do", "Map", "Channels", "Search" and "Me"
    And "Map" is the place marked as current
    And the composer sits above the bottom menu and only the menu keeps the bottom safe-area inset
    And the header still offers Back

  Scenario: mw-tbx1n.12: a thread on a phone still has the six places along the bottom, under its composer
    Given a phone 390 px wide and a view with a bead
    When a thread opens inside the shell
    Then the bottom menu offers "Needs you", "To do", "Map", "Channels", "Search" and "Me"
    And "Channels" is the place marked as current
    And the composer sits above the bottom menu and only the menu keeps the bottom safe-area inset
    And the header still offers Back

  Scenario: mw-tbx1n.12: on a wide screen the composer keeps the safe-area inset and there is no bottom menu
    Given a wide screen and a view with a bead
    When a thread opens inside the shell
    Then there is no bottom menu
    And the composer keeps the bottom safe-area inset

  Scenario: mw-6yhrp1: the inset every bar at the foot keeps is never less than a three-button bar's 48 px when that bar covers the window
    Given the app's stylesheet
    Then the bottom inset starts as the phone's reported one or 48 px, whichever is more
    And the bottom menu, the composer on a wide screen, the toasts and the sidebar's foot all keep that inset

  Scenario: mw-6ww.191: the 48 px floor is kept only when the phone's own bar covers the window, not when it sits below it
    Given a phone screen 915 px tall
    When the window reaches the screen's foot, the phone's bar is over it
    Then the bottom inset is the phone's reported one or 48 px, whichever is more
    When the window ends 48 px above the screen's foot, the phone's bar is below it
    Then the bottom inset is the phone's reported one alone, with no floor
    And a reported 34 px inset is kept both ways
    And the page starts watching the window, so a turn or a resize sets the inset again
