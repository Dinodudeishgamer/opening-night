// A message waiting to go out, with the one change it allows: cancelling.
import { Button } from '@/components/ui/button';
import { Row } from '@/components/ui/kit';
import { owner, type ScheduledMessage } from '@/lib/api';
import { confirmAction } from '@/lib/dialogs';
import { weekdayTime } from '@/lib/format';

/** A message waiting to go out. Cancelling is the only change: write a new one to say something else. */
export function ScheduledRow({
  item, night, busy, run,
}: {
  item: ScheduledMessage;
  night?: string;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const to = `${item.audience ?? 'Everyone'} (${item.recipients})`;
  return (
    <Row
      title={item.title}
      subtitle={[night, `to ${to}`, weekdayTime(item.send_at)].filter(Boolean).join(' · ')}
      right={
        <Button
          title="Cancel"
          size="sm"
          variant="secondary"
          loading={busy === `cancel:${item.id}`}
          onPress={() =>
            confirmAction({
              title: `Cancel "${item.title}"?`,
              message: `It was going out ${weekdayTime(item.send_at)}. Nothing is sent.`,
              confirmLabel: 'Cancel it',
              destructive: true,
              onConfirm: () => void run(`cancel:${item.id}`, () => owner.cancelScheduled(item.id)),
            })
          }
        />
      }
    />
  );
}
