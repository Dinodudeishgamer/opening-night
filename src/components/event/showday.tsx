// Showday. On the day of the showing, the event page opens with the night as
// one picture: when, when to be there, where, and who is sitting where.
// Dino types the seats in from the tickets in the Organizer; everyone, him
// included, sees them here on the day.
import { type Href, useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import type { EventCtx, Person } from '@/components/event/context';
import { Face } from '@/components/event/face';
import { eventTitle } from '@/components/event-card';
import { Button } from '@/components/ui/button';
import { Font, Radius, Spacing } from '@/constants/theme';
import { arriveBy, formatLabel, isCinemark, timeOnly } from '@/lib/format';
import { bySeat, isShowday } from '@/lib/seats';

const GOLD = '#F2B84B';
const INK = '#0A0A0C';
const BULBS = 15;

/** Who has a seat tonight: confirmed, or already checked in. */
const coming = (person: Person) => person.participant.checked_in_at !== null || person.participant.confirmation_status === 'attending';

export function ShowdaySection({ ctx }: { ctx: EventCtx }) {
  const { event, showtimes } = ctx.bundle;
  const router = useRouter();
  const showtime = showtimes.find((entry) => entry.id === event.selected_showtime_id);
  if (!showtime || event.ended_at) return null;

  const people = bySeat(ctx.people.filter(coming), (person) => person.participant.seat_label);
  const today = isShowday(showtime.starts_at);

  if (!today) return null;

  const mine = people.filter((person) => person.isMine);
  const anySeats = people.some((person) => person.participant.seat_label);

  return (
    <View style={styles.wrap}>
      <View style={styles.marquee}>
        <Bulbs />
        <Text style={styles.brand}>{"It's showday"}</Text>
        <Text style={styles.title}>{eventTitle(event)}</Text>

        <View style={styles.when}>
          <Text style={styles.time}>{timeOnly(showtime.starts_at)}</Text>
          <Text style={styles.arrive}>Be there by {arriveBy(showtime.starts_at)}</Text>
          <Text style={styles.where}>
            {showtime.theater.name} · {formatLabel(showtime)}
          </Text>
        </View>

        {mine.some((person) => person.participant.seat_label) && (
          <View style={styles.yours}>
            <Text style={styles.label}>{mine.length > 1 ? 'Your seats' : 'Your seat'}</Text>
            {mine.map((person) => (
              <Text key={person.participant.id} style={styles.yourSeat}>
                {person.participant.seat_label ?? '?'}
                {mine.length > 1 ? <Text style={styles.yourName}>{`  ${person.isMe ? 'You' : person.name}`}</Text> : null}
              </Text>
            ))}
          </View>
        )}

        <View style={styles.rule} />
        <Text style={styles.label}>{anySeats ? 'Who is sitting where' : 'Who is coming'}</Text>
        <View style={styles.seats}>
          {people.map((person) => (
            <View key={person.participant.id} style={styles.seat}>
              <View style={[styles.faceRing, person.isMine && styles.faceRingMine]}>
                <Face person={person} size={40} />
              </View>
              {anySeats && <Text style={styles.seatLabel}>{person.participant.seat_label ?? '–'}</Text>}
              <Text style={styles.seatName} numberOfLines={1}>
                {person.isMe ? 'You' : person.name.split(' ')[0]}
              </Text>
            </View>
          ))}
        </View>
        {!anySeats && <Text style={styles.soon}>Seats show up here once Dino adds them.</Text>}
        <Bulbs />
      </View>

      {ctx.settings?.rewards_qr && isCinemark(showtime.theater.name) && (
        <Button title="Buying snacks? 25% off with the rewards QR" icon="qr-code-outline" size="sm" onPress={() => router.push('/rewards' as Href)} />
      )}

    </View>
  );
}

function Bulbs() {
  return (
    <View style={styles.bulbs}>
      {Array.from({ length: BULBS }, (_, index) => (
        <View key={index} style={[styles.bulb, index % 2 === 1 && styles.bulbDim]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two },
  marquee: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(242,184,75,0.45)',
    backgroundColor: INK,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  bulbs: { flexDirection: 'row', justifyContent: 'space-between' },
  bulb: { width: 6, height: 6, borderRadius: 3, backgroundColor: GOLD },
  bulbDim: { opacity: 0.35 },
  brand: { fontFamily: Font.bold, fontSize: 12, lineHeight: 16, letterSpacing: 3, textTransform: 'uppercase', color: GOLD, textAlign: 'center', marginTop: Spacing.one },
  title: { fontFamily: Font.serifBold, fontSize: 26, lineHeight: 31, letterSpacing: -0.4, color: '#FFFFFF', textAlign: 'center' },
  when: { alignItems: 'center', gap: 2, marginTop: Spacing.one },
  time: { fontFamily: Font.serifBold, fontSize: 44, lineHeight: 50, color: GOLD },
  arrive: { fontFamily: Font.bold, fontSize: 16, lineHeight: 21, color: '#FFFFFF' },
  where: { fontFamily: Font.regular, fontSize: 14, lineHeight: 19, color: 'rgba(255,255,255,0.7)', textAlign: 'center' },
  yours: { alignItems: 'center', gap: 2, marginTop: Spacing.two },
  yourSeat: { fontFamily: Font.serifBold, fontSize: 34, lineHeight: 40, color: GOLD },
  yourName: { fontFamily: Font.bold, fontSize: 15, color: '#FFFFFF' },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(242,184,75,0.45)', marginVertical: Spacing.two },
  label: { fontFamily: Font.bold, fontSize: 11, lineHeight: 15, letterSpacing: 2, textTransform: 'uppercase', color: 'rgba(255,255,255,0.6)', textAlign: 'center' },
  seats: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Spacing.three, rowGap: Spacing.three, paddingVertical: Spacing.one },
  seat: { alignItems: 'center', width: 58, gap: 3 },
  faceRing: { borderRadius: 24, padding: 2, borderWidth: 2, borderColor: 'transparent' },
  faceRingMine: { borderColor: GOLD },
  seatLabel: { fontFamily: Font.bold, fontSize: 15, lineHeight: 19, color: GOLD },
  seatName: { fontFamily: Font.regular, fontSize: 12, lineHeight: 16, color: '#FFFFFF' },
  soon: { fontFamily: Font.regular, fontSize: 13, lineHeight: 18, color: 'rgba(255,255,255,0.6)', textAlign: 'center' },
});
