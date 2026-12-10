import { runWithScope } from '../../database/requestScope';
import { scopedById, scopedOwnerById, scopedWriteById } from '../queryUtils';

describe('queryUtils S2 scope helpers', () => {
  const CHILD_A = '11111111-1111-4111-8111-111111111111';
  const MEMBER = 'member-1';

  test('governance/share tables never expand for care-team grants', () => {
    runWithScope({ actingUserId: MEMBER, careTeamChildIds: [CHILD_A] }, () => {
      for (const table of ['report_shares', 'child_shares', 'caregiver_shares', 'access_logs']) {
        expect(scopedById(table, 'id-1', MEMBER).where).toBe('id = $1 AND user_id = $2');
        expect(scopedWriteById(table, 'id-1', MEMBER).where).toBe('id = $1 AND user_id = $2');
      }
    });
  });

  test('scopedWriteById restricts care-team writes to author_user_id = actingUserId', () => {
    runWithScope({ actingUserId: MEMBER, careTeamChildIds: [CHILD_A] }, () => {
      const write = scopedWriteById('sensory_assessments', 'a-1', MEMBER, 17);
      expect(write.where).toBe(
        'id = $17 AND (user_id = $18 OR (child_id = ANY($19::uuid[]) AND author_user_id = $20))',
      );
      expect(write.params).toEqual(['a-1', MEMBER, [CHILD_A], MEMBER]);
      expect(write.nextIndex).toBe(21);
    });
  });

  test('scopedOwnerById never expands for care-team grants', () => {
    runWithScope({ actingUserId: MEMBER, careTeamChildIds: [CHILD_A] }, () => {
      const owner = scopedOwnerById('sensory_assessments', 'a-1', MEMBER);
      expect(owner.where).toBe('id = $1 AND user_id = $2');
      expect(owner.params).toEqual(['a-1', MEMBER]);
    });
  });
});
