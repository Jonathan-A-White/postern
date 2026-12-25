Feature: Not double-spending our own unconfirmed send (mw-1589l.28)

  Scenario: AC3: two messages sent within a minute both broadcast without a mempool conflict
    Given the backend has one spendable coin and a stale unspent list that never drops it
    When two messages are sent one after another
    Then both broadcasts succeed with different transaction ids
    And the second transaction does not spend the coin the first transaction already spent

  Scenario: mw-tfne4.33: a third message in a chain of unconfirmed sends never respends an earlier one's change
    Given the backend has one spendable coin and a stale unspent list that never catches up on a whole chain
    When three messages are sent one after another
    Then all three broadcasts succeed with different transaction ids
    And no later transaction spends an outpoint an earlier transaction already spent
    And no transaction names the same outpoint twice among its inputs

  Scenario: mw-06ggew.108: a message sent while another is still on its way waits for it, so they never take the same coin
    Given the backend has one spendable coin and holds the first broadcast unanswered
    When a second message is sent while the first is still on its way
    Then the second message lists no coins until the first has gone
    And the second transaction does not spend the coin the first transaction spent
