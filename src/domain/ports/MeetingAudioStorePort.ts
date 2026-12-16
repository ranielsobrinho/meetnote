export interface MeetingAudioStorePort {
  deleteMeetingAudio(meetingId: string): Promise<void>;
}
