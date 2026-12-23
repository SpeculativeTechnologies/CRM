import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { FIELD_RESTRICTED_ADDITIONAL_PERMISSIONS_REQUIRED } from 'twenty-shared/constants';
import { CalendarChannelVisibility } from 'twenty-shared/types';

import { TimelineCalendarEventService } from 'src/engine/core-modules/calendar/timeline-calendar-event.service';
import { FileUrlService } from 'src/engine/core-modules/file/file-url/file-url.service';
import { RelatedPersonIdsService } from 'src/engine/core-modules/related-person-ids/services/related-person-ids.service';
import { MessageCalendarTargetReadinessService } from 'src/engine/core-modules/target/services/message-calendar-target-readiness.service';
import { UserWorkspaceEntity } from 'src/engine/core-modules/user-workspace/user-workspace.entity';
import { CalendarChannelEntity } from 'src/engine/metadata-modules/calendar-channel/entities/calendar-channel.entity';
import { ConnectedAccountEntity } from 'src/engine/metadata-modules/connected-account/entities/connected-account.entity';
import { getWorkspaceContext } from 'src/engine/twenty-orm/storage/orm-workspace-context.storage';
import { WorkspaceOrmManager } from 'src/engine/twenty-orm/workspace-orm.manager';
import { CallRecordingStatus } from 'src/modules/call-recording/common/enums/call-recording-status.enum';

jest.mock('src/engine/twenty-orm/storage/orm-workspace-context.storage');

describe('TimelineCalendarEventService', () => {
  let service: TimelineCalendarEventService;

  const event = {
    id: 'event',
    title: 'Meeting',
    description: 'Private details',
    calendarEventParticipants: [{ personId: 'person' }],
    calendarChannelEventAssociations: [],
  };
  const request = {
    currentWorkspaceMemberId: 'member',
    workspaceId: 'workspace',
    personIds: ['person'],
    page: 1,
    pageSize: 10,
  };
  const repositories = {
    calendarEvent: {
      count: jest.fn(),
      find: jest.fn(),
      findAndCount: jest.fn(),
    },
    workspaceMember: { findOne: jest.fn() },
    callRecording: { find: jest.fn() },
  };
  const getRepository = jest.fn(
    (name: keyof typeof repositories) => repositories[name],
  );
  const findChannels = jest.fn();

  const setObjects = (objectIdByNameSingular: Record<string, string>) => {
    jest.mocked(getWorkspaceContext).mockReturnValue({
      objectIdByNameSingular,
    } as ReturnType<typeof getWorkspaceContext>);
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        TimelineCalendarEventService,
        {
          provide: WorkspaceOrmManager,
          useValue: {
            getRepository,
            executeInWorkspaceContext: (read: () => Promise<unknown>) => read(),
          },
        },
        {
          provide: getRepositoryToken(CalendarChannelEntity),
          useValue: { find: findChannels },
        },
        { provide: getRepositoryToken(ConnectedAccountEntity), useValue: {} },
        { provide: getRepositoryToken(UserWorkspaceEntity), useValue: {} },
        {
          provide: FileUrlService,
          useValue: { signFirstFilesFieldFileUrl: jest.fn() },
        },
        {
          provide: RelatedPersonIdsService,
          useValue: {
            getRelatedPersonIds: jest.fn().mockResolvedValue(['person']),
          },
        },
        {
          provide: MessageCalendarTargetReadinessService,
          useValue: {
            resolveTargetFilter: jest.fn().mockResolvedValue({
              fieldName: 'targetCompanyId',
              recordId: 'company',
            }),
          },
        },
      ],
    }).compile();

    service = module.get(TimelineCalendarEventService);
    setObjects({ calendarEvent: 'event-object' });
    repositories.calendarEvent.count.mockResolvedValue(1);
    repositories.calendarEvent.find.mockResolvedValue([{ id: event.id }]);
    repositories.calendarEvent.findAndCount.mockResolvedValue([[event], 1]);
    repositories.callRecording.find.mockResolvedValue([]);
    repositories.workspaceMember.findOne.mockResolvedValue(null);
  });

  it('should return a private company event without recording metadata', async () => {
    const result = await service.getCalendarEventsFromObjectRecord({
      ...request,
      objectNameSingular: 'company',
      recordId: 'company',
    });

    expect(result).toMatchObject({
      totalNumberOfCalendarEvents: 1,
      relatedPersonIds: ['person'],
      timelineCalendarEvents: [
        {
          id: event.id,
          title: FIELD_RESTRICTED_ADDITIONAL_PERMISSIONS_REQUIRED,
          description: FIELD_RESTRICTED_ADDITIONAL_PERMISSIONS_REQUIRED,
          visibility: CalendarChannelVisibility.METADATA,
          participants: [{ personId: 'person' }],
          callRecordings: [],
        },
      ],
    });
    expect(getRepository).not.toHaveBeenCalledWith(
      'callRecording',
      expect.anything(),
    );
  });

  it('should retain shared event details without recording metadata', async () => {
    repositories.calendarEvent.findAndCount.mockResolvedValue([
      [
        {
          ...event,
          calendarChannelEventAssociations: [{ calendarChannelId: 'channel' }],
        },
      ],
      1,
    ]);
    findChannels.mockResolvedValue([
      { id: 'channel', visibility: CalendarChannelVisibility.SHARE_EVERYTHING },
    ]);

    const result = await service.getCalendarEventsFromPersonIds(request);

    expect(result.timelineCalendarEvents).toMatchObject([
      {
        title: event.title,
        description: event.description,
        callRecordings: [],
      },
    ]);
    expect(repositories.callRecording.find).not.toHaveBeenCalled();
  });

  it('should keep recordings grouped by event when the object exists', async () => {
    setObjects({ callRecording: 'recording-object' });
    const recording = {
      id: 'recording',
      status: CallRecordingStatus.COMPLETED,
      applicationId: 'app',
    };

    repositories.calendarEvent.count.mockResolvedValue(2);
    repositories.calendarEvent.find.mockResolvedValue([
      { id: 'other' },
      { id: event.id },
    ]);
    repositories.calendarEvent.findAndCount.mockResolvedValue([
      [event, { ...event, id: 'other' }],
      2,
    ]);
    repositories.callRecording.find.mockResolvedValue([
      { ...recording, calendarEventId: event.id },
    ]);

    const result = await service.getCalendarEventsFromPersonIds(request);

    expect(result.timelineCalendarEvents).toMatchObject([
      { id: 'other', callRecordings: [] },
      { id: event.id, callRecordings: [recording] },
    ]);
  });

  it('should propagate failures reading an installed recording object', async () => {
    setObjects({ callRecording: 'recording-object' });
    const error = new Error('Recording query failed');

    repositories.callRecording.find.mockRejectedValueOnce(error);

    await expect(service.getCalendarEventsFromPersonIds(request)).rejects.toBe(
      error,
    );
  });
});
