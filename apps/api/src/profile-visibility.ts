// T223: account numbers are easy to walk through, so a number alone must not give a
// name or a photo. An account can be looked up by number when it chose to be public
// (an @username or a live published project), and always by itself. Otherwise the
// answer is the one of an account that does not exist.
/** SQL condition on `account` (the name account_users has in the query). */
export const publicAccountSqlV2=(account='account_users')=>`(${account}.username IS NOT NULL OR EXISTS(SELECT 1 FROM v2_public_projects shown
  WHERE shown.user_id=${account}.id AND (EXISTS(SELECT 1 FROM library_beats beat WHERE shown.kind='beat' AND beat.id=shown.project_id AND beat.user_id=shown.user_id AND beat.deleted_at IS NULL)
   OR EXISTS(SELECT 1 FROM library_packs pack WHERE shown.kind='pack' AND pack.id=shown.project_id AND pack.user_id=shown.user_id AND pack.deleted_at IS NULL))))`;
/** The same, or the viewer's own account; `viewer` is the parameter with the viewer's id or null. */
export const visibleAccountSqlV2=(viewer:string,account='account_users')=>`(${account}.id=${viewer}::int OR ${publicAccountSqlV2(account)})`;
