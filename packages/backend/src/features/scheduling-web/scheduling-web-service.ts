// Compatibility entrypoint: all channels share the scheduling command service.
export { createSchedulingCommandService as createSchedulingWebService } from '../scheduling-commands/index.js';
export type {
  SchedulingCommandServiceOptions as SchedulingWebServiceOptions,
  SchedulingCompletionFactoryOptions as SchedulingWebCompletionFactoryOptions,
  SchedulingCompletionService as SchedulingWebCompletionService,
  SchedulingCommandService as SchedulingWebService,
  SchedulingState as SchedulingWebState,
  ScheduleCompletionRecordView as WebCompletionRecord,
  ScheduleRevisionView as WebRevision,
  ScheduleView as WebSchedule,
  RecurrenceRuleInput as WebRuleInput,
  RecurrenceRuleView as WebRule,
  ScheduleFields as WebFields,
  ScheduleFormat as WebFormat,
  ScheduleStatusLabel as WebStatus,
} from '../scheduling-commands/index.js';
