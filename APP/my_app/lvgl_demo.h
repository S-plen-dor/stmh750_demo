#ifndef __LVGL_DEMO_H
#define __LVGL_DEMO_H

#include <stdint.h>

void lvgl_demo(void);
void lvgl_demo_show_page(uint8_t page_id);
void lvgl_demo_set_meeting_title(const char * text);
void lvgl_demo_set_meeting_subtitle(const char * text);
void lvgl_demo_set_terminal_time(const char * text);
void lvgl_demo_set_terminal_weather(const char * text);
void lvgl_demo_set_terminal_date(const char * text);
void lvgl_demo_set_terminal_info(const char * time_text, const char * weather_text, const char * date_text);
void lvgl_demo_set_asr_text(const char * text);
void lvgl_demo_set_upload_progress(uint8_t percent);
void lvgl_demo_set_minutes(const char * text);
void lvgl_demo_set_schedule_text(const char * text);
void lvgl_demo_show_reminder(const char * text);
void lvgl_demo_push_waveform(uint8_t peak);
void lvgl_demo_show_waveform(uint8_t show);

#endif
