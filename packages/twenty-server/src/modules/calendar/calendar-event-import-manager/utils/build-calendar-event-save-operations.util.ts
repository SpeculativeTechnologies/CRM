import { isDefined } from 'twenty-shared/utils';
import { v4 as uuid } from 'uuid';

import { type CalendarEventSaveOperations } from 'src/modules/calendar/calendar-event-import-manager/types/calendar-event-save-operations.type';
import { type CalendarEventSavePlan } from 'src/modules/calendar/calendar-event-import-manager/types/calendar-event-save-plan.type';
import { type CalendarChannelEventAssociationWorkspaceEntity } from 'src/modules/calendar/common/standard-objects/calendar-channel-event-association.workspace-entity';
import { type FetchedCalendarEvent } from 'src/modules/calendar/common/types/fetched-calendar-event.type';
import { type FetchedParticipantWithCalendarEventId } from 'src/modules/calendar/common/types/fetched-participant-with-calendar-event-id.type';
import { isLargeContactList } from 'src/modules/contact-creation-manager/utils/is-large-contact-list.util';

export const buildCalendarEventSaveOperations = ({
  fetchedCalendarEvents,
  existingAssociations,
  calendarChannelId,
}: {
  fetchedCalendarEvents: FetchedCalendarEvent[];
  existingAssociations: CalendarChannelEventAssociationWorkspaceEntity[];
  calendarChannelId: string;
}): CalendarEventSavePlan => {
  const existingAssociationByEventExternalId = new Map(
    existingAssociations.map((association) => [
      association.eventExternalId,
      association,
    ]),
  );

  const largeCalendarEventIds = new Set<string>();
  const saveOperations: CalendarEventSaveOperations = {
    calendarEventsToInsert: [],
    calendarEventsToUpdate: [],
    associationsToInsert: [],
    associationsToUpdate: [],
  };
  const participantsOfNewEvents: FetchedParticipantWithCalendarEventId[] = [];
  const participantsOfExistingEvents: FetchedParticipantWithCalendarEventId[] =
    [];

  for (const fetchedCalendarEvent of fetchedCalendarEvents) {
    const {
      id: eventExternalId,
      participants,
      recurringEventExternalId = '',
    } = fetchedCalendarEvent;

    const calendarEvent = {
      iCalUid: fetchedCalendarEvent.iCalUid,
      title: fetchedCalendarEvent.title,
      description: fetchedCalendarEvent.description,
      startsAt: fetchedCalendarEvent.startsAt,
      endsAt: fetchedCalendarEvent.endsAt,
      location: fetchedCalendarEvent.location,
      isFullDay: fetchedCalendarEvent.isFullDay,
      isCanceled: fetchedCalendarEvent.isCanceled,
      conferenceSolution: fetchedCalendarEvent.conferenceSolution,
      conferenceLink: {
        primaryLinkLabel: fetchedCalendarEvent.conferenceLinkLabel,
        primaryLinkUrl: fetchedCalendarEvent.conferenceLinkUrl,
        secondaryLinks: [],
      },
      externalCreatedAt: fetchedCalendarEvent.externalCreatedAt,
      externalUpdatedAt: fetchedCalendarEvent.externalUpdatedAt,
    };

    const existingAssociation =
      existingAssociationByEventExternalId.get(eventExternalId);

    const calendarEventId = existingAssociation?.calendarEventId ?? uuid();

    // Later syncs insert only new guests. Classify the full invitation before
    // computing the participant diff so even a single addition is covered.
    if (isLargeContactList(participants.map(({ handle }) => handle))) {
      largeCalendarEventIds.add(calendarEventId);
    }

    if (isDefined(existingAssociation)) {
      saveOperations.calendarEventsToUpdate.push({
        criteria: calendarEventId,
        partialEntity: calendarEvent,
      });
      saveOperations.associationsToUpdate.push({
        criteria: existingAssociation.id,
        partialEntity: { recurringEventExternalId },
      });
      participantsOfExistingEvents.push(
        ...participants.map((participant) => ({
          ...participant,
          calendarEventId,
        })),
      );

      continue;
    }

    saveOperations.calendarEventsToInsert.push({
      id: calendarEventId,
      ...calendarEvent,
    });
    saveOperations.associationsToInsert.push({
      calendarEventId,
      eventExternalId,
      calendarChannelId,
      recurringEventExternalId,
    });
    participantsOfNewEvents.push(
      ...participants.map((participant) => ({
        ...participant,
        calendarEventId,
      })),
    );
  }

  return {
    largeCalendarEventIds,
    saveOperations,
    participantsOfNewEvents,
    participantsOfExistingEvents,
  };
};
