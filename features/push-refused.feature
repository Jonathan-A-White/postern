Feature: Notifications are not said to be on unless the backend knows the phone

  Scenario: mw-uir710e: a registration the backend refuses leaves notifications off
    Given a phone that is not yet subscribed, and a backend that refuses to register it
    When he turns notifications on
    Then he is told it could not register
    And the app does not say notifications are on

  Scenario: mw-uir710e: a browser that never says whether it is subscribed still has notifications offered
    Given a browser that never answers whether it is subscribed
    When the app asks whether notifications are on
    Then after 30 seconds the answer is no
