-- Clear upload icon references whose attachment row was already deleted.
--
-- Replacing or clearing a workspace icon used to release the old upload through a quota
-- update that cleared the persistence context, so the workspace row was detached before
-- Hibernate flushed the new icon. The attachment delete committed while the icon columns
-- stayed on the deleted upload id, leaving Settings and the sidebar rendering a blank
-- placeholder forever. The same dangling reference can exist on a space icon.
--
-- Compare the stored text against attachments.id as text so a malformed value never fails
-- the cast, and require the attachment to belong to the icon's own workspace: an upload is
-- scoped to one workspace and can never be adopted by another.

UPDATE workspaces w
SET icon_type = NULL,
    icon_value = NULL,
    icon_color = NULL
WHERE w.icon_type = 'UPLOAD'
  AND NOT EXISTS (
      SELECT 1
      FROM attachments a
      WHERE a.id::text = w.icon_value
        AND a.workspace_id = w.id
  );

UPDATE spaces s
SET icon_type = NULL,
    icon_value = NULL,
    icon_color = NULL
WHERE s.icon_type = 'UPLOAD'
  AND NOT EXISTS (
      SELECT 1
      FROM attachments a
      WHERE a.id::text = s.icon_value
        AND a.workspace_id = s.workspace_id
  );
