/**
 ****************************************************************************************************
 * @file        lvgl_demo.c
 * @brief       LVGL meeting terminal demo
 ****************************************************************************************************
 */

#include "lvgl_demo.h"
//#include "./BSP/led.h"
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "uart_app.h"
#include "INMP441_app.h"
#include "RTC_app.h"
#include "cloud_app.h"
#include "lvgl.h"
#include "lv_port_disp_template.h"
#include "lv_port_indev_template.h"

LV_IMG_DECLARE(img_meeting_mgmt);
LV_IMG_DECLARE(img_schedule_mgmt);

/* FreeRTOS task config */
/* Above LVGL: a 1KB audio frame takes ~22 ms at 460800 within a 32 ms DMA
 * half-window, so the blocking send must not be preempted by rendering. */
#define INMP441_DEMO_TASK_PRIO  4
#define INMP441_DEMO_STK_SIZE   512
#define LVGL_DEMO_TASK_PRIO     3
#define LVGL_DEMO_STK_SIZE      4096

#define UI_TEXT_LEN             64
#define UI_ASR_TEXT_LEN         256

#define TXT_SCHEDULE_MGMT       "\xE6\x97\xA5\xE7\xA8\x8B\xE7\xAE\xA1\xE7\x90\x86"
#define TXT_TIME                "\xE6\x99\x82\xE9\x96\x93"
#define TXT_WEATHER             "\xE5\xA4\xA9\xE6\xB0\x94"
#define TXT_DATE                "\xE6\x97\xA5\xE6\x9C\x9F"
#define TXT_SUNNY_26C           "\xE6\x99\xB4\x20\x32\x36\x43"
#define TXT_MAR_25              "\x33\xE6\x9C\x88\x32\x35\xE6\x97\xA5"
#define TXT_REC_START           "\xE5\xBC\x80\xE5\xA7\x8B\xE8\xAE\xB0\xE5\xBD\x95"    /* 开始记录 */
#define TXT_REC_STOP            "\xE5\x81\x9C\xE6\xAD\xA2\xE8\xAE\xB0\xE5\xBD\x95"    /* 停止记录 */
#define TXT_ASR_WAIT            "\xE7\xAD\x89\xE5\xBE\x85\xE8\xAF\xAD\xE9\x9F\xB3\xE8\xAF\x86\xE5\x88\xAB..."    /* 等待语音识别... */
#define TXT_RECORDING           "\xE5\xBD\x95\xE9\x9F\xB3\xE4\xB8\xAD..."                                    /* 录音中... */
#define TXT_UPLOADING           "\xE4\xB8\x8A\xE4\xBC\xA0\xE8\xAF\x86\xE5\x88\xAB\xE4\xB8\xAD..."            /* 上传识别中... */
#define TXT_MINUTES_TAB         "\xE4\xBC\x9A\xE8\xAE\xAE\xE7\xBA\xAA\xE8\xA6\x81"    /* 会议纪要 */
#define TXT_NO_MINUTES          "\xE6\x9A\x82\xE6\x97\xA0\xE7\xBA\xAA\xE8\xA6\x81"    /* 暂无纪要 */
#define TXT_SCHED               "\xE6\x97\xA5\xE7\xA8\x8B"                            /* 日程 */
#define TXT_NO_SCHED            "\xE6\x9A\x82\xE6\x97\xA0\xE6\x97\xA5\xE7\xA8\x8B"    /* 暂无日程 */
#define TXT_REMIND_TITLE        "\xE6\x97\xA5\xE7\xA8\x8B\xE6\x8F\x90\xE9\x86\x92"    /* 日程提醒 */
#define TXT_REMIND_OK           "\xE7\x9F\xA5\xE9\x81\x93\xE4\xBA\x86"                /* 知道了 */

typedef struct
{
    char meeting_title[UI_TEXT_LEN];
    char meeting_subtitle[UI_TEXT_LEN];
    char time_text[UI_TEXT_LEN];
    char weather_text[UI_TEXT_LEN];
    char date_text[UI_TEXT_LEN];
    char asr_text[UI_ASR_TEXT_LEN];
    char schedule_text[192];
    uint8_t current_page;
    uint8_t requested_page;
    uint8_t page_switch_pending;
    uint8_t ui_refresh_pending;
} ui_cache_t;

static TaskHandle_t INMP441DemoTask_Handler;
static TaskHandle_t LVGLDemoTask_Handler;

static ui_cache_t ui_cache = {
    "",
    "Room A / Ready",
    "14:30",
    TXT_SUNNY_26C,
    TXT_MAR_25,
    TXT_ASR_WAIT,
    TXT_NO_SCHED,
    0U,
    0U,
    1U,
    1U
};

static ui_cache_t ui_cache_rendered = {
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    0xFFU,
    0U,
    0U,
    0U
};

static lv_obj_t * ui_root_obj;
static lv_obj_t * meeting_page_obj;
static lv_obj_t * minutes_page_obj;
static lv_obj_t * schedule_page_obj;
static lv_obj_t * meeting_tab_btn;
static lv_obj_t * minutes_tab_btn;
static lv_obj_t * schedule_tab_btn;
static lv_obj_t * meeting_tab_img;
static lv_obj_t * minutes_tab_label;
static lv_obj_t * schedule_tab_img;
static lv_obj_t * minutes_label;
static lv_obj_t * schedule_value_label;
static lv_obj_t * meeting_title_label;
static lv_obj_t * meeting_subtitle_label;
static lv_obj_t * time_value_label;
static lv_obj_t * weather_value_label;
static lv_obj_t * date_value_label;
static lv_obj_t * rec_btn;
static lv_obj_t * rec_btn_label;
static lv_obj_t * asr_value_label;
static uint8_t recording_active = 0U;

/* ---- Audio waveform on-screen display ---- */
#define WAVEFORM_BARS      80
#define WAVEFORM_W         620
#define WAVEFORM_H         110
#define WAVEFORM_BUF_SIZE  32   /* ring buffer between INMP441 task → LVGL task */

static lv_obj_t * waveform_cont = NULL;
static lv_obj_t * waveform_bar[WAVEFORM_BARS];
static uint32_t  waveform_head = 0U;

/* Lock-free SPSC ring buffer: INMP441 task (prio 4) writes, LVGL task (prio 3)
 * reads.  Volatile + DMB ensures ordering on Cortex-M7. */
static uint8_t  wf_ring[WAVEFORM_BUF_SIZE];
static volatile uint32_t wf_wr = 0U;
static volatile uint32_t wf_rd = 0U;

/* ---- Gesture detector state ---- */
static lv_coord_t gesture_start_x;
static lv_coord_t gesture_start_y;

static void page_gesture_cb(lv_event_t * e);
static void inmp441_demo_task(void *pvParameters);
static void lvgl_demo_task(void *pvParameters);
static void terminal_ui_create(void);
static void terminal_ui_refresh(void);
static void page_btn_event_cb(lv_event_t * e);
static void rec_btn_event_cb(lv_event_t * e);
static void reminder_event_cb(lv_event_t * e);
static void set_active_page(uint8_t page_id);
static lv_obj_t * create_nav_btn(lv_obj_t * parent, uint16_t width, uint8_t page_id);
static lv_obj_t * create_info_card(lv_obj_t * parent, const char * title, lv_palette_t palette);
static void copy_text(char * dst, const char * src, uint32_t size);
static void apply_cjk_font(lv_obj_t * obj);
static void enable_event_bubble_recursive(lv_obj_t * obj);
static void waveform_flush_ring(void);

/* Enable event bubbling on obj and all its descendants so touch events
 * (PRESS / RELEASE / GESTURE) propagate from any child up to ui_root_obj. */
static void enable_event_bubble_recursive(lv_obj_t * obj)
{
    uint32_t i;
    uint32_t cnt;

    if (obj == NULL) {
        return;
    }

    lv_obj_add_flag(obj, LV_OBJ_FLAG_EVENT_BUBBLE);

    cnt = lv_obj_get_child_cnt(obj);
    for (i = 0U; i < cnt; i++) {
        enable_event_bubble_recursive(lv_obj_get_child(obj, i));
    }
}

void lvgl_demo(void)
{
    BaseType_t status;

    lv_init();
    lv_port_disp_init();
    lv_port_indev_init();
    uart_app_init();

    status = xTaskCreate((TaskFunction_t)inmp441_demo_task,
                (const char *)"inmp441_demo",
                (uint16_t)INMP441_DEMO_STK_SIZE,
                (void *)NULL,
                (UBaseType_t)INMP441_DEMO_TASK_PRIO,
                (TaskHandle_t *)&INMP441DemoTask_Handler);

    if (status != pdPASS) {
        my_printf(&huart1, "create inmp441_demo task failed\r\n");
        return;
    }

    status = xTaskCreate((TaskFunction_t)lvgl_demo_task,
                (const char *)"lvgl_demo",
                (uint16_t)LVGL_DEMO_STK_SIZE,
                (void *)NULL,
                (UBaseType_t)LVGL_DEMO_TASK_PRIO,
                (TaskHandle_t *)&LVGLDemoTask_Handler);

    if (status != pdPASS) {
        my_printf(&huart1, "create lvgl_demo task failed\r\n");
        return;
    }

    vTaskStartScheduler();
}

void lvgl_demo_show_page(uint8_t page_id)
{
    taskENTER_CRITICAL();
    ui_cache.requested_page = (page_id > 2U) ? 2U : page_id;
    ui_cache.page_switch_pending = 1U;
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_meeting_title(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.meeting_title, text, sizeof(ui_cache.meeting_title));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_meeting_subtitle(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.meeting_subtitle, text, sizeof(ui_cache.meeting_subtitle));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_terminal_time(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.time_text, text, sizeof(ui_cache.time_text));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_terminal_weather(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.weather_text, text, sizeof(ui_cache.weather_text));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_terminal_date(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.date_text, text, sizeof(ui_cache.date_text));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_terminal_info(const char * time_text, const char * weather_text, const char * date_text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.time_text, time_text, sizeof(ui_cache.time_text));
    copy_text(ui_cache.weather_text, weather_text, sizeof(ui_cache.weather_text));
    copy_text(ui_cache.date_text, date_text, sizeof(ui_cache.date_text));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_asr_text(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.asr_text, text, sizeof(ui_cache.asr_text));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

void lvgl_demo_set_upload_progress(uint8_t percent)
{
    char buf[32];

    /* "上传中 NN%" */
    (void)snprintf(buf, sizeof(buf), "\xE4\xB8\x8A\xE4\xBC\xA0\xE4\xB8\xAD %u%%", percent);
    lvgl_demo_set_asr_text(buf);
}

void lvgl_demo_set_schedule_text(const char * text)
{
    taskENTER_CRITICAL();
    copy_text(ui_cache.schedule_text,
              ((text != NULL) && (text[0] != '\0')) ? text : TXT_NO_SCHED,
              sizeof(ui_cache.schedule_text));
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

/* The two functions below touch LVGL objects directly: they are only called
 * from CLOUD_APP_Poll, which runs in the LVGL task itself. */
void lvgl_demo_set_minutes(const char * text)
{
    if ((minutes_label == NULL) || (text == NULL))
    {
        return;
    }

    lv_label_set_text(minutes_label, (text[0] != '\0') ? text : TXT_NO_MINUTES);
}

void lvgl_demo_show_reminder(const char * text)
{
    static const char * btns[] = {TXT_REMIND_OK, ""};
    lv_obj_t * mbox;

    if (text == NULL)
    {
        return;
    }

    mbox = lv_msgbox_create(NULL, TXT_REMIND_TITLE, text, btns, false);
    apply_cjk_font(mbox);
    lv_obj_set_width(mbox, 420);
    lv_obj_center(mbox);
    lv_obj_add_event_cb(mbox, reminder_event_cb, LV_EVENT_VALUE_CHANGED, NULL);
}

static void reminder_event_cb(lv_event_t * e)
{
    lv_msgbox_close(lv_event_get_current_target(e));
}

static void inmp441_demo_task(void *pvParameters)
{
    LV_UNUSED(pvParameters);

    if (INMP441_APP_Init() != HAL_OK) {
        vTaskDelete(NULL);
    }

    while(1)
    {
        INMP441_APP_Poll();
        vTaskDelay(1);
    }
}

static void lvgl_demo_task(void *pvParameters)
{
    uint8_t need_refresh;

    LV_UNUSED(pvParameters);

    terminal_ui_create();

    while(1)
    {
        RTC_APP_Poll();
        CLOUD_APP_Poll();

        taskENTER_CRITICAL();
        need_refresh = ui_cache.ui_refresh_pending;
        ui_cache.ui_refresh_pending = 0U;
        taskEXIT_CRITICAL();

        if(need_refresh != 0U) {
            terminal_ui_refresh();
        }

        lv_timer_handler();

        vTaskDelay(5);
    }
}

void vApplicationStackOverflowHook(TaskHandle_t xTask, char *pcTaskName)
{
    (void)xTask;

    my_printf(&huart1, "\r\n!!STACK OVERFLOW: %s!!\r\n", pcTaskName);

    while(1)
    {
    }
}

static void terminal_ui_create(void)
{
    lv_obj_t * scr = lv_scr_act();
    lv_obj_t * header;
    lv_obj_t * content;
    lv_obj_t * panel;
    lv_obj_t * badge;
    lv_obj_t * badge_label;
    lv_obj_t * title_img;
    lv_obj_t * info_wrap;
    lv_obj_t * card;
    lv_obj_clean(scr);
    lv_obj_set_style_bg_color(scr, lv_palette_lighten(LV_PALETTE_BLUE_GREY, 5), 0);

    ui_root_obj = lv_obj_create(scr);
    lv_obj_set_size(ui_root_obj, 760, 430);
    lv_obj_center(ui_root_obj);
    lv_obj_clear_flag(ui_root_obj, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(ui_root_obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(ui_root_obj, page_gesture_cb, LV_EVENT_ALL, NULL);
    lv_obj_set_style_radius(ui_root_obj, 24, 0);
    lv_obj_set_style_border_width(ui_root_obj, 0, 0);
    lv_obj_set_style_bg_color(ui_root_obj, lv_palette_lighten(LV_PALETTE_BLUE_GREY, 4), 0);
    lv_obj_set_style_pad_left(ui_root_obj, 18, 0);
    lv_obj_set_style_pad_right(ui_root_obj, 18, 0);
    lv_obj_set_style_pad_top(ui_root_obj, 16, 0);
    lv_obj_set_style_pad_bottom(ui_root_obj, 18, 0);

    header = lv_obj_create(ui_root_obj);
    lv_obj_set_size(header, 724, 58);
    lv_obj_align(header, LV_ALIGN_TOP_MID, 0, 0);
    lv_obj_clear_flag(header, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_radius(header, 20, 0);
    lv_obj_set_style_border_width(header, 0, 0);
    lv_obj_set_style_bg_color(header, lv_color_white(), 0);
    lv_obj_set_style_pad_all(header, 6, 0);
    lv_obj_set_style_pad_column(header, 8, 0);
    lv_obj_set_layout(header, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(header, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(header, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    meeting_tab_btn = create_nav_btn(header, 230, 0U);
    meeting_tab_img = lv_img_create(meeting_tab_btn);
    lv_img_set_src(meeting_tab_img, &img_meeting_mgmt);
    lv_obj_center(meeting_tab_img);

    minutes_tab_btn = create_nav_btn(header, 230, 1U);
    minutes_tab_label = lv_label_create(minutes_tab_btn);
    apply_cjk_font(minutes_tab_label);
    lv_label_set_text(minutes_tab_label, TXT_MINUTES_TAB);
    lv_obj_center(minutes_tab_label);

    schedule_tab_btn = create_nav_btn(header, 230, 2U);
    schedule_tab_img = lv_img_create(schedule_tab_btn);
    lv_img_set_src(schedule_tab_img, &img_schedule_mgmt);
    lv_obj_center(schedule_tab_img);

    content = lv_obj_create(ui_root_obj);
    lv_obj_set_size(content, 724, 336);
    lv_obj_align(content, LV_ALIGN_BOTTOM_MID, 0, 0);
    lv_obj_clear_flag(content, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_radius(content, 20, 0);
    lv_obj_set_style_bg_opa(content, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(content, 0, 0);
    lv_obj_set_style_pad_all(content, 0, 0);

    meeting_page_obj = lv_obj_create(content);
    lv_obj_set_size(meeting_page_obj, 724, 336);
    lv_obj_align(meeting_page_obj, LV_ALIGN_CENTER, 0, 0);
    lv_obj_clear_flag(meeting_page_obj, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_opa(meeting_page_obj, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(meeting_page_obj, 0, 0);
    lv_obj_set_style_pad_all(meeting_page_obj, 0, 0);
    lv_obj_add_flag(meeting_page_obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(meeting_page_obj, page_gesture_cb, LV_EVENT_ALL, NULL);

    panel = lv_obj_create(meeting_page_obj);
    lv_obj_set_size(panel, 700, 320);
    lv_obj_center(panel);
    lv_obj_clear_flag(panel, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_radius(panel, 20, 0);
    lv_obj_set_style_bg_color(panel, lv_color_white(), 0);
    lv_obj_set_style_bg_grad_color(panel, lv_palette_lighten(LV_PALETTE_BLUE, 4), 0);
    lv_obj_set_style_bg_grad_dir(panel, LV_GRAD_DIR_VER, 0);
    lv_obj_set_style_pad_all(panel, 28, 0);
    lv_obj_set_layout(panel, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(panel, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(panel, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    badge = lv_obj_create(panel);
    lv_obj_set_size(badge, 140, 34);
    lv_obj_clear_flag(badge, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(badge, lv_palette_main(LV_PALETTE_GREEN), 0);
    lv_obj_set_style_border_width(badge, 0, 0);
    badge_label = lv_label_create(badge);
    lv_label_set_text(badge_label, "READY");
    lv_obj_center(badge_label);

    title_img = lv_img_create(panel);
    lv_img_set_src(title_img, &img_meeting_mgmt);
    lv_obj_set_style_img_recolor(title_img, lv_palette_main(LV_PALETTE_BLUE), 0);
    lv_obj_set_style_img_recolor_opa(title_img, LV_OPA_COVER, 0);

    meeting_title_label = lv_label_create(panel);
    apply_cjk_font(meeting_title_label);
    lv_label_set_text(meeting_title_label, ui_cache.meeting_title);
    lv_obj_set_style_text_color(meeting_title_label, lv_color_black(), 0);

    meeting_subtitle_label = lv_label_create(panel);
    apply_cjk_font(meeting_subtitle_label);
    lv_label_set_text(meeting_subtitle_label, ui_cache.meeting_subtitle);
    lv_obj_set_style_text_color(meeting_subtitle_label, lv_palette_darken(LV_PALETTE_GREY, 2), 0);

    rec_btn = lv_btn_create(panel);
    lv_obj_set_size(rec_btn, 180, 44);
    lv_obj_set_style_radius(rec_btn, 16, 0);
    lv_obj_set_style_bg_color(rec_btn, lv_palette_main(LV_PALETTE_BLUE), 0);
    lv_obj_add_event_cb(rec_btn, rec_btn_event_cb, LV_EVENT_CLICKED, NULL);
    rec_btn_label = lv_label_create(rec_btn);
    apply_cjk_font(rec_btn_label);
    lv_label_set_text(rec_btn_label, TXT_REC_START);
    lv_obj_center(rec_btn_label);

    /* ---- Waveform display (hidden until recording starts) ---- */
    {
        uint32_t bi;
        lv_coord_t bar_w = (WAVEFORM_W - (WAVEFORM_BARS - 1U)) / WAVEFORM_BARS;
        lv_coord_t gap_px = 1;

        if (bar_w < 3) { bar_w = 3; gap_px = 0; }
        if (bar_w > 8) { bar_w = 8; }

        waveform_cont = lv_obj_create(panel);
        lv_obj_set_size(waveform_cont, WAVEFORM_W, WAVEFORM_H);
        lv_obj_set_style_radius(waveform_cont, 12, 0);
        lv_obj_set_style_bg_color(waveform_cont, lv_color_make(0x1A, 0x1A, 0x2E), 0);
        lv_obj_set_style_border_width(waveform_cont, 0, 0);
        lv_obj_set_style_pad_all(waveform_cont, 0, 0);
        lv_obj_clear_flag(waveform_cont, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_add_flag(waveform_cont, LV_OBJ_FLAG_HIDDEN);

        for (bi = 0U; bi < WAVEFORM_BARS; bi++) {
            waveform_bar[bi] = lv_obj_create(waveform_cont);
            lv_obj_set_size(waveform_bar[bi], bar_w, 2);
            lv_obj_set_pos(waveform_bar[bi],
                           (lv_coord_t)(bi * (bar_w + gap_px)),
                           (WAVEFORM_H - 2) / 2);
            lv_obj_set_style_radius(waveform_bar[bi], 1, 0);
            lv_obj_set_style_bg_color(waveform_bar[bi], lv_palette_main(LV_PALETTE_BLUE), 0);
            lv_obj_set_style_border_width(waveform_bar[bi], 0, 0);
            lv_obj_set_style_pad_all(waveform_bar[bi], 0, 0);
            lv_obj_clear_flag(waveform_bar[bi], LV_OBJ_FLAG_SCROLLABLE);
        }
    }

    asr_value_label = lv_label_create(panel);
    apply_cjk_font(asr_value_label);
    lv_label_set_long_mode(asr_value_label, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(asr_value_label, 620);
    lv_obj_set_style_text_align(asr_value_label, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_set_style_text_color(asr_value_label, lv_palette_darken(LV_PALETTE_GREY, 1), 0);
    lv_label_set_text(asr_value_label, ui_cache.asr_text);

    minutes_page_obj = lv_obj_create(content);
    lv_obj_set_size(minutes_page_obj, 724, 336);
    lv_obj_align(minutes_page_obj, LV_ALIGN_CENTER, 0, 0);
    lv_obj_clear_flag(minutes_page_obj, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_opa(minutes_page_obj, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(minutes_page_obj, 0, 0);
    lv_obj_set_style_pad_all(minutes_page_obj, 0, 0);
    lv_obj_add_flag(minutes_page_obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(minutes_page_obj, page_gesture_cb, LV_EVENT_ALL, NULL);

    /* Scrollable panel: the LLM summary can be far taller than the screen. */
    panel = lv_obj_create(minutes_page_obj);
    lv_obj_set_size(panel, 700, 320);
    lv_obj_center(panel);
    lv_obj_set_style_radius(panel, 20, 0);
    lv_obj_set_style_bg_color(panel, lv_color_white(), 0);
    lv_obj_set_style_pad_all(panel, 20, 0);
    minutes_label = lv_label_create(panel);
    apply_cjk_font(minutes_label);
    lv_label_set_long_mode(minutes_label, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(minutes_label, 640);
    lv_obj_set_style_text_color(minutes_label, lv_color_black(), 0);
    lv_label_set_text(minutes_label, TXT_NO_MINUTES);

    schedule_page_obj = lv_obj_create(content);
    lv_obj_set_size(schedule_page_obj, 724, 336);
    lv_obj_align(schedule_page_obj, LV_ALIGN_CENTER, 0, 0);
    lv_obj_clear_flag(schedule_page_obj, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_opa(schedule_page_obj, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(schedule_page_obj, 0, 0);
    lv_obj_set_style_pad_all(schedule_page_obj, 0, 0);
    lv_obj_add_flag(schedule_page_obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(schedule_page_obj, page_gesture_cb, LV_EVENT_ALL, NULL);

    info_wrap = lv_obj_create(schedule_page_obj);
    lv_obj_set_size(info_wrap, 700, 320);
    lv_obj_center(info_wrap);
    lv_obj_clear_flag(info_wrap, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_opa(info_wrap, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(info_wrap, 0, 0);
    lv_obj_set_style_pad_all(info_wrap, 0, 0);
    lv_obj_set_style_pad_row(info_wrap, 16, 0);
    lv_obj_set_style_pad_column(info_wrap, 16, 0);
    lv_obj_set_layout(info_wrap, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info_wrap, LV_FLEX_FLOW_ROW_WRAP);

    card = create_info_card(info_wrap, TXT_TIME, LV_PALETTE_BLUE);
    time_value_label = lv_label_create(card);
    lv_obj_set_style_text_font(time_value_label, &lv_font_montserrat_32, 0);
    lv_label_set_text(time_value_label, ui_cache.time_text);

    card = create_info_card(info_wrap, TXT_WEATHER, LV_PALETTE_ORANGE);
    weather_value_label = lv_label_create(card);
    apply_cjk_font(weather_value_label);
    lv_label_set_text(weather_value_label, ui_cache.weather_text);

    card = create_info_card(info_wrap, TXT_DATE, LV_PALETTE_GREEN);
    date_value_label = lv_label_create(card);
    apply_cjk_font(date_value_label);
    lv_label_set_text(date_value_label, ui_cache.date_text);

    card = create_info_card(info_wrap, TXT_SCHED, LV_PALETTE_DEEP_PURPLE);
    schedule_value_label = lv_label_create(card);
    apply_cjk_font(schedule_value_label);
    lv_label_set_long_mode(schedule_value_label, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(schedule_value_label, 300);
    lv_label_set_text(schedule_value_label, ui_cache.schedule_text);

    /* Enable event bubbling on the entire widget tree so touch events
     * from any child (buttons, labels, panels) bubble up to ui_root_obj. */
    enable_event_bubble_recursive(ui_root_obj);

    terminal_ui_refresh();
}

static lv_obj_t * create_nav_btn(lv_obj_t * parent, uint16_t width, uint8_t page_id)
{
    lv_obj_t * btn;

    btn = lv_btn_create(parent);
    lv_obj_set_size(btn, width, 46);
    lv_obj_set_style_radius(btn, 16, 0);
    lv_obj_set_style_border_width(btn, 0, 0);
    lv_obj_set_style_shadow_width(btn, 0, 0);
    lv_obj_set_style_pad_all(btn, 0, 0);
    lv_obj_add_event_cb(btn, page_btn_event_cb, LV_EVENT_CLICKED, (void *)(uintptr_t)page_id);

    return btn;
}

static lv_obj_t * create_info_card(lv_obj_t * parent, const char * title, lv_palette_t palette)
{
    lv_obj_t * card;
    lv_obj_t * title_label;

    card = lv_obj_create(parent);
    lv_obj_set_size(card, 342, 152);
    lv_obj_clear_flag(card, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_radius(card, 18, 0);
    lv_obj_set_style_pad_left(card, 18, 0);
    lv_obj_set_style_pad_right(card, 18, 0);
    lv_obj_set_style_pad_top(card, 16, 0);
    lv_obj_set_style_pad_bottom(card, 16, 0);
    lv_obj_set_style_pad_row(card, 12, 0);
    lv_obj_set_style_border_width(card, 1, 0);
    lv_obj_set_style_border_color(card, lv_palette_lighten(palette, 3), 0);
    lv_obj_set_style_bg_color(card, lv_color_white(), 0);
    lv_obj_set_layout(card, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(card, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);

    title_label = lv_label_create(card);
    apply_cjk_font(title_label);
    lv_label_set_text(title_label, title);
    lv_obj_set_style_text_color(title_label, lv_palette_darken(palette, 2), 0);

    return card;
}

static void terminal_ui_refresh(void)
{
    ui_cache_t cache_snapshot;
    uint8_t page_to_show;
    uint8_t page_changed = 0U;

    /* Flush waveform ring buffer before anything else (fast, safe). */
    waveform_flush_ring();

    taskENTER_CRITICAL();
    cache_snapshot = ui_cache;
    taskEXIT_CRITICAL();

    if (strcmp(ui_cache_rendered.meeting_title, cache_snapshot.meeting_title) != 0) {
        lv_label_set_text(meeting_title_label, cache_snapshot.meeting_title);
        copy_text(ui_cache_rendered.meeting_title, cache_snapshot.meeting_title, sizeof(ui_cache_rendered.meeting_title));
    }

    if (strcmp(ui_cache_rendered.meeting_subtitle, cache_snapshot.meeting_subtitle) != 0) {
        lv_label_set_text(meeting_subtitle_label, cache_snapshot.meeting_subtitle);
        copy_text(ui_cache_rendered.meeting_subtitle, cache_snapshot.meeting_subtitle, sizeof(ui_cache_rendered.meeting_subtitle));
    }

    if (strcmp(ui_cache_rendered.time_text, cache_snapshot.time_text) != 0) {
        lv_label_set_text(time_value_label, cache_snapshot.time_text);
        copy_text(ui_cache_rendered.time_text, cache_snapshot.time_text, sizeof(ui_cache_rendered.time_text));
    }

    if (strcmp(ui_cache_rendered.weather_text, cache_snapshot.weather_text) != 0) {
        lv_label_set_text(weather_value_label, cache_snapshot.weather_text);
        copy_text(ui_cache_rendered.weather_text, cache_snapshot.weather_text, sizeof(ui_cache_rendered.weather_text));
    }

    if (strcmp(ui_cache_rendered.date_text, cache_snapshot.date_text) != 0) {
        lv_label_set_text(date_value_label, cache_snapshot.date_text);
        copy_text(ui_cache_rendered.date_text, cache_snapshot.date_text, sizeof(ui_cache_rendered.date_text));
    }

    if (strcmp(ui_cache_rendered.asr_text, cache_snapshot.asr_text) != 0) {
        lv_label_set_text(asr_value_label, cache_snapshot.asr_text);
        copy_text(ui_cache_rendered.asr_text, cache_snapshot.asr_text, sizeof(ui_cache_rendered.asr_text));
    }

    if (strcmp(ui_cache_rendered.schedule_text, cache_snapshot.schedule_text) != 0) {
        lv_label_set_text(schedule_value_label, cache_snapshot.schedule_text);
        copy_text(ui_cache_rendered.schedule_text, cache_snapshot.schedule_text, sizeof(ui_cache_rendered.schedule_text));
    }

    page_to_show = cache_snapshot.current_page;

    if(cache_snapshot.page_switch_pending != 0U) {
        page_to_show = cache_snapshot.requested_page;

        taskENTER_CRITICAL();
        ui_cache.current_page = page_to_show;
        ui_cache.page_switch_pending = 0U;
        taskEXIT_CRITICAL();
    }

    if (ui_cache_rendered.current_page != page_to_show) {
        page_changed = 1U;
        ui_cache_rendered.current_page = page_to_show;
    }

    if (page_changed != 0U) {
        set_active_page(page_to_show);
        lv_obj_update_layout(ui_root_obj);
    }
}

static void rec_btn_event_cb(lv_event_t * e)
{
    LV_UNUSED(e);

    if (recording_active == 0U) {
        recording_active = 1U;
        INMP441_APP_StartRecording();        /* capture to SRAM; nothing sent yet */
        lv_label_set_text(rec_btn_label, TXT_REC_STOP);
        lv_obj_set_style_bg_color(rec_btn, lv_palette_main(LV_PALETTE_RED), 0);
        lvgl_demo_set_asr_text(TXT_RECORDING);
        lvgl_demo_show_waveform(1U);         /* show live waveform */
    } else {
        recording_active = 0U;
        INMP441_APP_StopRecording();         /* rate-limited upload of the buffer */
        lv_label_set_text(rec_btn_label, TXT_REC_START);
        lv_obj_set_style_bg_color(rec_btn, lv_palette_main(LV_PALETTE_BLUE), 0);
        lvgl_demo_set_asr_text(TXT_UPLOADING);
        lvgl_demo_show_waveform(0U);         /* hide waveform, show upload status */
    }
}

static void page_btn_event_cb(lv_event_t * e)
{
    uint8_t page = (uint8_t)(uintptr_t)lv_event_get_user_data(e);

    taskENTER_CRITICAL();
    ui_cache.current_page = page;
    ui_cache.requested_page = page;
    ui_cache.page_switch_pending = 1U;
    ui_cache.ui_refresh_pending = 1U;
    taskEXIT_CRITICAL();
}

static void page_gesture_cb(lv_event_t * e)
{
    lv_event_code_t code = lv_event_get_code(e);
    lv_indev_t * indev = lv_event_get_indev(e);

    if (indev == NULL) {
        return;
    }

    if (code == LV_EVENT_PRESSED) {
        lv_point_t pt;
        lv_indev_get_point(indev, &pt);
        gesture_start_x = pt.x;
        gesture_start_y = pt.y;
        my_printf(&huart1, "[GESTURE] PRESS at %d,%d\r\n", (int)pt.x, (int)pt.y);
    } else if (code == LV_EVENT_GESTURE) {
        /* LVGL built-in gesture: accumulated movement exceeds gesture_limit */
        lv_dir_t dir = lv_indev_get_gesture_dir(indev);
        uint8_t cur;
        taskENTER_CRITICAL();
        cur = ui_cache.current_page;
        taskEXIT_CRITICAL();

        my_printf(&huart1, "[GESTURE] LVGL gesture dir=%d cur=%u\r\n", (int)dir, cur);

        if (dir == LV_DIR_LEFT && cur < 2U) {
            lvgl_demo_show_page(cur + 1U);
        } else if (dir == LV_DIR_RIGHT && cur > 0U) {
            lvgl_demo_show_page(cur - 1U);
        }
    } else if (code == LV_EVENT_RELEASED) {
        lv_point_t pt;
        lv_indev_get_point(indev, &pt);
        lv_coord_t dx = pt.x - gesture_start_x;
        lv_coord_t dy = pt.y - gesture_start_y;

        my_printf(&huart1, "[GESTURE] RELEASE dx=%d dy=%d\r\n", (int)dx, (int)dy);

        /* Horizontal swipe: 60 px dead-zone and |dx| > |dy| */
        if (LV_ABS(dx) > 60 && LV_ABS(dx) > LV_ABS(dy)) {
            uint8_t cur;
            taskENTER_CRITICAL();
            cur = ui_cache.current_page;
            taskEXIT_CRITICAL();

            if (dx < 0 && cur < 2U) {
                lvgl_demo_show_page(cur + 1U);  /* ← swipe left: next page */
            } else if (dx > 0 && cur > 0U) {
                lvgl_demo_show_page(cur - 1U);  /* → swipe right: prev page */
            }
        }
    }
}

static void anim_ready_hide_cb(lv_anim_t * anim)
{
    lv_obj_t * page = (lv_obj_t *)anim->var;
    lv_obj_add_flag(page, LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_x(page, 0);  /* reset offset for next switch */
}

static void set_active_page(uint8_t page_id)
{
    lv_obj_t * pages[3] = {meeting_page_obj, minutes_page_obj, schedule_page_obj};
    lv_obj_t * btns[3] = {meeting_tab_btn, minutes_tab_btn, schedule_tab_btn};
    lv_color_t active_bg = lv_palette_main(LV_PALETTE_BLUE);
    lv_color_t active_fg = lv_color_white();
    lv_color_t inactive_bg = lv_palette_lighten(LV_PALETTE_BLUE_GREY, 4);
    lv_color_t inactive_fg = lv_palette_darken(LV_PALETTE_GREY, 2);

    static uint8_t prev_page = 0;
    uint8_t old_page;
    uint8_t i;

    /* --- Tab button styles (instant, no animation) --- */
    for (i = 0U; i < 3U; i++) {
        if (i == page_id) {
            lv_obj_set_style_bg_color(btns[i], active_bg, 0);
        } else {
            lv_obj_set_style_bg_color(btns[i], inactive_bg, 0);
        }
    }

    lv_obj_set_style_img_recolor(meeting_tab_img, (page_id == 0U) ? active_fg : inactive_fg, 0);
    lv_obj_set_style_img_recolor_opa(meeting_tab_img, LV_OPA_COVER, 0);
    lv_obj_set_style_text_color(minutes_tab_label, (page_id == 1U) ? active_fg : inactive_fg, 0);
    lv_obj_set_style_img_recolor(schedule_tab_img, (page_id == 2U) ? active_fg : inactive_fg, 0);
    lv_obj_set_style_img_recolor_opa(schedule_tab_img, LV_OPA_COVER, 0);

    old_page = prev_page;

    /* First load / same-page tap: no animation, just ensure correct visibility */
    if (old_page == page_id) {
        for (i = 0U; i < 3U; i++) {
            if (i == page_id) {
                lv_obj_clear_flag(pages[i], LV_OBJ_FLAG_HIDDEN);
                lv_obj_set_x(pages[i], 0);
            } else {
                lv_obj_add_flag(pages[i], LV_OBJ_FLAG_HIDDEN);
                lv_obj_set_x(pages[i], 0);
            }
        }
        return;
    }
    prev_page = page_id;

    /* Kill any in-flight animations on these two pages (rapid-tap guard) */
    lv_anim_del(pages[old_page], (lv_anim_exec_xcb_t)lv_obj_set_x);
    lv_anim_del(pages[page_id], (lv_anim_exec_xcb_t)lv_obj_set_x);

    /* Direction: swiping rightward (page N→N+1) slides left, and vice versa */
    int8_t dir = (page_id > old_page) ? 1 : -1;
    lv_coord_t sw = 800;  /* content width */

    /* --- Show new page parked off-screen --- */
    lv_obj_clear_flag(pages[page_id], LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_x(pages[page_id], dir * sw);

    /* --- Animate old page out --- */
    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, pages[old_page]);
    lv_anim_set_exec_cb(&a, (lv_anim_exec_xcb_t)lv_obj_set_x);
    lv_anim_set_values(&a, 0, -dir * sw);
    lv_anim_set_time(&a, 200);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_set_ready_cb(&a, anim_ready_hide_cb);
    lv_anim_start(&a);

    /* --- Animate new page in (slide to x=0) --- */
    lv_anim_init(&a);
    lv_anim_set_var(&a, pages[page_id]);
    lv_anim_set_exec_cb(&a, (lv_anim_exec_xcb_t)lv_obj_set_x);
    lv_anim_set_values(&a, dir * sw, 0);
    lv_anim_set_time(&a, 200);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
}

static void copy_text(char * dst, const char * src, uint32_t size)
{
    if(size == 0U) {
        return;
    }

    if(src == NULL) {
        dst[0] = '\0';
        return;
    }

    strncpy(dst, src, size - 1U);
    dst[size - 1U] = '\0';
}

static void apply_cjk_font(lv_obj_t * obj)
{
    lv_obj_set_style_text_font(obj, &lv_font_simsun_16_cjk, 0);
}

/* ---- Audio waveform (called from INMP441 task, prio 4) ---- */
void lvgl_demo_push_waveform(uint8_t peak)
{
    uint32_t next = (wf_wr + 1U) % WAVEFORM_BUF_SIZE;

    if (next == wf_rd) {
        return;   /* ring full, drop oldest sample implicitly */
    }

    wf_ring[wf_wr] = peak;
    __DMB();
    wf_wr = next;
}

/* ---- Audio waveform (called from LVGL task, prio 3) ---- */
static void waveform_flush_ring(void)
{
    lv_coord_t h;
    lv_obj_t * bar;

    if (waveform_cont == NULL) {
        return;
    }

    while (wf_rd != wf_wr) {
        uint8_t peak = wf_ring[wf_rd];
        __DMB();
        wf_rd = (wf_rd + 1U) % WAVEFORM_BUF_SIZE;

        h = (lv_coord_t)(((uint32_t)peak * (WAVEFORM_H - 4U)) / 255U) + 2U;
        if (h > WAVEFORM_H) { h = WAVEFORM_H; }

        bar = waveform_bar[waveform_head];
        if (bar != NULL) {
            lv_obj_set_height(bar, h);
            lv_obj_set_y(bar, (WAVEFORM_H - h) / 2);
        }

        waveform_head = (waveform_head + 1U) % WAVEFORM_BARS;
    }
}

/* ---- Show/hide waveform (called from LVGL task) ---- */
void lvgl_demo_show_waveform(uint8_t show)
{
    uint32_t i;

    if (waveform_cont == NULL) {
        return;
    }

    if (show != 0U) {
        /* Drain stale samples, reset bars, and make visible */
        wf_rd = wf_wr;
        waveform_head = 0U;
        for (i = 0U; i < WAVEFORM_BARS; i++) {
            lv_obj_set_height(waveform_bar[i], 2);
            lv_obj_set_y(waveform_bar[i], (WAVEFORM_H - 2) / 2);
        }
        lv_obj_clear_flag(waveform_cont, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_add_flag(waveform_cont, LV_OBJ_FLAG_HIDDEN);
    }
}
