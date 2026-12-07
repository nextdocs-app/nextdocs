package com.nextdocs.api.notification.schedule;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.nextdocs.api.notification.service.MentionNotificationService;
import org.junit.jupiter.api.Test;

class MentionNotificationJobTest {

    private final MentionNotificationService service = mock(MentionNotificationService.class);
    private final MentionNotificationJob job = new MentionNotificationJob(service);

    @Test
    void drainsAPassWithWork() {
        when(service.dispatchPending()).thenReturn(2);

        job.drain();

        verify(service).dispatchPending();
    }

    @Test
    void toleratesAnEmptyPass() {
        when(service.dispatchPending()).thenReturn(0);

        job.drain();

        verify(service).dispatchPending();
    }

    @Test
    void keepsTheScheduleAliveAfterAFailure() {
        when(service.dispatchPending()).thenThrow(new IllegalStateException("database down"));

        assertThatCode(job::drain).doesNotThrowAnyException();
    }
}
