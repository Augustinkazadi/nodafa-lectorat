import { prisma } from "@/lib/prisma";
import { dateAtMidnight, dateKey } from "@/lib/datetime";

export type BirthdayPerson = {
  id: number;
  prenom: string;
  nom: string;
  dateNaissance: Date;
  photo: string | null;
};

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Jour / mois de naissance (date-only stockée en UTC). */
function birthMonthDay(birth: Date) {
  return { month: birth.getUTCMonth(), day: birth.getUTCDate() };
}

/** Semaine calendaire lundi → dimanche (fuseau serveur, pour la notif hebdo). */
export function getCurrentWeekRange(now = new Date()) {
  const day = now.getDay(); // 0 dimanche
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = startOfDay(now);
  monday.setDate(monday.getDate() + diffToMonday);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  sunday.setHours(23, 59, 59, 999);
  return { monday, sunday };
}

export function anniversaryOnYear(birth: Date, year: number) {
  const { month, day } = birthMonthDay(birth);
  return new Date(year, month, day);
}

export function formatNames(people: BirthdayPerson[]) {
  return people.map((p) => `${p.prenom} ${p.nom}`).join(", ");
}

export function weekDedupeKey(now = new Date()) {
  const { monday } = getCurrentWeekRange(now);
  const y = monday.getFullYear();
  const oneJan = new Date(y, 0, 1);
  const week = Math.ceil((((monday.getTime() - oneJan.getTime()) / 86400000) + oneJan.getDay() + 1) / 7);
  return `birthday-week-${y}-W${week}`;
}

export function dayDedupeKey(now = new Date()) {
  const iso = dateKey(now);
  return `birthday-day-${iso}`;
}

export async function loadBirthdayPeople(): Promise<BirthdayPerson[]> {
  const users = await prisma.user.findMany({
    where: { isActive: true, dateNaissance: { not: null } },
    select: { id: true, prenom: true, nom: true, dateNaissance: true, photo: true },
  });
  return users
    .filter((u) => u.dateNaissance != null)
    .map((u) => ({
      id: u.id,
      prenom: u.prenom,
      nom: u.nom,
      dateNaissance: u.dateNaissance as Date,
      photo: u.photo ?? null,
    }));
}

export function peopleWithBirthdayThisWeek(people: BirthdayPerson[], now = new Date()) {
  const { monday, sunday } = getCurrentWeekRange(now);
  const year = now.getFullYear();
  return people.filter((p) => {
    const anni = anniversaryOnYear(p.dateNaissance, year);
    const anniNext = anniversaryOnYear(p.dateNaissance, year + 1);
    return (anni >= monday && anni <= sunday) || (anniNext >= monday && anniNext <= sunday);
  });
}

/** Anniversaires du jour selon le calendrier Kinshasa. */
export function peopleWithBirthdayToday(people: BirthdayPerson[], now = new Date()) {
  const iso = dateKey(now);
  const [, mm, dd] = iso.split("-").map(Number);
  const month = mm - 1;
  return people.filter((p) => {
    const { month: bm, day: bd } = birthMonthDay(p.dateNaissance);
    return bm === month && bd === dd;
  });
}

/** Beau texte publié dans le journal le jour J uniquement. */
export function buildBirthdayJournalMessage(person: BirthdayPerson) {
  const name = `${person.prenom} ${person.nom}`.trim();
  return [
    `🎂 Joyeux anniversaire, ${name} !`,
    ``,
    `Aujourd’hui, toute la famille du Lectorat Notre-Dame de Fatima`,
    `s’unit pour célébrer ta vie et rendre grâce à Dieu pour toi.`,
    ``,
    `Que le Seigneur te bénisse abondamment :`,
    `santé du corps, paix du cœur, joie durable, sagesse et protection.`,
    `Qu’Il ouvre devant toi des chemins de lumière,`,
    `et qu’Il t’entoure de Sa grâce chaque jour de cette nouvelle année.`,
    ``,
    `« Que le Seigneur te bénisse et te garde ;`,
    `que le Seigneur fasse briller sur toi Son visage et t’accorde Sa grâce. »`,
    `(Nb 6, 24-25)`,
    ``,
    `Chers lecteurs, lectrices et amis :`,
    `laissez un mot ici et souhaitez-lui toutes les merveilles du monde —`,
    `amour, réussite, bonheur, sérénité et mille bénédictions ! 🌟🙏`,
    ``,
    `Avec toute notre affection 💛`,
  ].join("\n");
}

export type BirthdayFeedItem = {
  id: string;
  feedType: "BIRTHDAY";
  content: string;
  title: string;
  birthdayUserId: number;
  image: string | null;
  mediaUrl: string | null;
  mediaType: "IMAGE" | null;
  createdAt: Date;
  author: { prenom: string; nom: string; photo: string | null };
  likes: [];
  comments: [];
};

/** Cartes journal visibles uniquement le jour de l’anniversaire (Kinshasa). */
export async function getTodayBirthdayFeedItems(now = new Date()): Promise<BirthdayFeedItem[]> {
  const people = await loadBirthdayPeople();
  const todayPeople = peopleWithBirthdayToday(people, now);
  if (!todayPeople.length) return [];

  const todayIso = dateKey(now);
  const createdAt = dateAtMidnight(todayIso);

  return todayPeople.map((p) => {
    const fullName = `${p.prenom} ${p.nom}`.trim();
    return {
      id: `birthday_${p.id}_${todayIso}`,
      feedType: "BIRTHDAY" as const,
      content: buildBirthdayJournalMessage(p),
      title: `Joyeux anniversaire — ${fullName}`,
      birthdayUserId: p.id,
      image: p.photo || null,
      mediaUrl: p.photo || null,
      mediaType: p.photo ? ("IMAGE" as const) : null,
      createdAt,
      author: { prenom: "Paroisse Notre Dame de Fatima", nom: "", photo: null },
      likes: [],
      comments: [],
    };
  });
}

async function notifyAllUsers(payload: {
  title: string;
  message: string;
  kind: string;
  dedupeKey: string;
  url?: string;
}) {
  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: { id: true },
  });

  let created = 0;
  for (const user of users) {
    try {
      await prisma.notification.create({
        data: {
          title: payload.title,
          message: payload.message,
          kind: payload.kind,
          dedupeKey: payload.dedupeKey,
          url: payload.url || "/notifications",
          userId: user.id,
        },
      });
      created += 1;
    } catch {
      // dedupe unique : déjà notifié
    }
  }
  return created;
}

/** Notifications inchangées (semaine + jour J). */
export async function syncBirthdayNotifications(now = new Date()) {
  const people = await loadBirthdayPeople();
  const weekPeople = peopleWithBirthdayThisWeek(people, now);
  const todayPeople = peopleWithBirthdayToday(people, now);

  const result = {
    weekCount: weekPeople.length,
    todayCount: todayPeople.length,
    weekNames: formatNames(weekPeople),
    todayNames: formatNames(todayPeople),
    notificationsCreated: 0,
  };

  if (weekPeople.length > 0) {
    const countLabel =
      weekPeople.length === 1
        ? "1 personne"
        : `${weekPeople.length} personnes`;
    const weekIds = weekPeople.map((p) => p.id).join(",");
    result.notificationsCreated += await notifyAllUsers({
      title: "Anniversaires de la semaine",
      message: `Cette semaine, nous allons fêter l'anniversaire de ${countLabel} : ${result.weekNames}.`,
      kind: "BIRTHDAY_WEEK",
      dedupeKey: weekDedupeKey(now),
      url: `/notifications?wish=week&ids=${weekIds}`,
    });
  }

  if (todayPeople.length > 0) {
    const countLabel =
      todayPeople.length === 1
        ? "1 personne"
        : `${todayPeople.length} personnes`;
    const dayIds = todayPeople.map((p) => p.id).join(",");
    result.notificationsCreated += await notifyAllUsers({
      title: "Anniversaire(s) aujourd'hui 🎂",
      message: `Aujourd'hui, jour J : nous fêtons l'anniversaire de ${countLabel} : ${result.todayNames}. Joyeux anniversaire !`,
      kind: "BIRTHDAY_DAY",
      dedupeKey: dayDedupeKey(now),
      url: `/notifications?wish=day&ids=${dayIds}`,
    });
  }

  return result;
}
