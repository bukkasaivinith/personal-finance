
# Whiteboard

Open Whiteboard from the website sidebar. Create and edit boards on the website. The installed phone app opens the same canvas with pan and zoom, note details and attachments. It also has its own phone reminder toggle.

Drag a paper by its grip or resize it from its lower corner. The same handles accept arrow keys. Scroll toward the right or bottom edge to extend the canvas. Use **Find a paper** to jump to a filtered or sorted result. Pinned papers stay above overlapping papers. Choosing a sort affects the results picker so it preserves your layout.

Notes save to Supabase after you stop typing. Use **Done** to finish saving before closing. **Undo edit** restores recent text and checklist edits while the editor is open. **Undo last action** covers the last canvas change. Recover boards and papers from **Trash**, or use **Delete permanently** to remove a trashed board and all of its notes, attachments, and reminders. Files removed inside a note can be restored there. Attachments support files up to 6 MB, with images and audio viewable in the note. Other documents, including PDFs, can be downloaded. Voice recording uses the browser's microphone permission and stops after one minute.

## Deployment

1. Apply the Whiteboard migrations in order: `20261214120000_whiteboard.sql`, `20261214121000_whiteboard_reminders.sql`, and `20261214122000_delete_trashed_whiteboards.sql`. If the first two migrations are already applied, run only the third.
2. Generate a Web Push VAPID key pair (for example, `npx web-push generate-vapid-keys --json`). Use the public key as `VITE_WHITEBOARD_VAPID_PUBLIC_KEY` in the website build. Set `WHITEBOARD_VAPID_PUBLIC_KEY`, `WHITEBOARD_VAPID_PRIVATE_KEY`, `WHITEBOARD_VAPID_CONTACT` (a valid mailto or HTTPS contact URI), and a randomly generated `WHITEBOARD_CRON_SECRET` in Supabase Edge Function secrets. Keep the private key and cron secret out of the website build. The contact URI identifies the Web Push sender and does not send email reminders.
3. Deploy `supabase functions deploy whiteboard-reminders --no-verify-jwt`. The function checks the dedicated cron bearer secret before making any database request.
4. Enable Supabase Cron and the `pg_net` extension. In Supabase Vault create two entries named `whiteboard_project_url` (the project's HTTPS base URL without a trailing slash) and `whiteboard_cron_secret` (the same secret set on the Edge Function). Schedule the function once per minute:

~~~sql
select cron.schedule('whiteboard-reminders', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'whiteboard_project_url')
      || '/functions/v1/whiteboard-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' ||
        (select decrypted_secret from vault.decrypted_secrets where name = 'whiteboard_cron_secret')
    ),
    body := '{}'::jsonb
  );
$job$);
~~~

Deploy the website, open the installed app and tap **Enable phone reminders**. Set a reminder at least two minutes ahead on a paper from the website. The scheduled notification shows a generic Whiteboard message. The phone and browser control whether they vibrate. Reminder dates and times use India time. Trashed boards and papers, and fully completed checklists, are excluded from new reminder deliveries.
