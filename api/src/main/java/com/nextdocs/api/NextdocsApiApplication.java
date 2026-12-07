package com.nextdocs.api;

import com.nextdocs.api.attachment.config.AttachmentProperties;
import com.nextdocs.api.document.config.DocumentProperties;
import com.nextdocs.api.notification.config.MentionNotificationProperties;
import com.nextdocs.api.search.config.SearchProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
@EnableConfigurationProperties({
    DocumentProperties.class,
    AttachmentProperties.class,
    SearchProperties.class,
    MentionNotificationProperties.class
})
public class NextdocsApiApplication {

    public static void main(String[] args) {
        SpringApplication.run(NextdocsApiApplication.class, args);
    }
}
