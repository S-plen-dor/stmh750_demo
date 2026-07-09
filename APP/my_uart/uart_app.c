#include "uart_app.h"

uint8_t uart1_rx_dma_buffer[BUF_SIZE];
uint8_t uart1_ringbuf_pool[BUF_SIZE];
struct rt_ringbuffer ring_buffer1;
uint8_t uart1_data_buf[BUF_SIZE];

uint8_t uart2_rx_dma_buffer[BUF_SIZE];
uint8_t uart2_ringbuf_pool[BUF_SIZE];
struct rt_ringbuffer ring_buffer2;
uint8_t uart2_data_buf[BUF_SIZE];
static uint8_t uart_app_initialized = 0U;

static struct rt_ringbuffer *uart_get_ringbuffer(UART_HandleTypeDef *huart);

int my_printf(UART_HandleTypeDef *huart, const char *format, ...)
{
	char buffer[512];
	va_list arg;
	int len;

	va_start(arg, format);
	len = vsnprintf(buffer, sizeof(buffer), format, arg);
	va_end(arg);

	HAL_UART_Transmit(huart, (uint8_t *)buffer, (uint16_t)len, 0xFF);

	return len;
}

static void uart_forward(UART_HandleTypeDef *huart, uint8_t *data, uint16_t len)
{
	if ((huart == NULL) || (data == NULL) || (len == 0U))
	{
		return;
	}

	HAL_UART_Transmit(huart, data, len, 1000);
}

static struct rt_ringbuffer *uart_get_ringbuffer(UART_HandleTypeDef *huart)
{
	if (huart == NULL)
	{
		return NULL;
	}

	if (huart->Instance == USART1)
	{
		return &ring_buffer1;
	}

	if (huart->Instance == USART2)
	{
		return &ring_buffer2;
	}

	return NULL;
}

void uart_app_init(void)
{
	if (uart_app_initialized != 0U)
	{
		return;
	}

	rt_ringbuffer_init(&ring_buffer1, uart1_ringbuf_pool, BUF_SIZE);
	HAL_UARTEx_ReceiveToIdle_DMA(&huart1, uart1_rx_dma_buffer, sizeof(uart1_rx_dma_buffer));
	__HAL_DMA_DISABLE_IT(&hdma_usart1_rx, DMA_IT_HT);

	rt_ringbuffer_init(&ring_buffer2, uart2_ringbuf_pool, BUF_SIZE);
	HAL_UARTEx_ReceiveToIdle_DMA(&huart2, uart2_rx_dma_buffer, sizeof(uart2_rx_dma_buffer));
	__HAL_DMA_DISABLE_IT(&hdma_usart2_rx, DMA_IT_HT);

	uart_app_initialized = 1U;
}

void HAL_UARTEx_RxEventCallback(UART_HandleTypeDef *huart, uint16_t Size)
{
	if (huart->Instance == USART1)
	{
		HAL_UART_DMAStop(huart);
		rt_ringbuffer_put(&ring_buffer1, uart1_rx_dma_buffer, Size);
		memset(uart1_rx_dma_buffer, 0, sizeof(uart1_rx_dma_buffer));
		HAL_UARTEx_ReceiveToIdle_DMA(&huart1, uart1_rx_dma_buffer, sizeof(uart1_rx_dma_buffer));
		__HAL_DMA_DISABLE_IT(&hdma_usart1_rx, DMA_IT_HT);
	}

	if (huart->Instance == USART2)
	{
		HAL_UART_DMAStop(huart);
		rt_ringbuffer_put(&ring_buffer2, uart2_rx_dma_buffer, Size);
		memset(uart2_rx_dma_buffer, 0, sizeof(uart2_rx_dma_buffer));
		HAL_UARTEx_ReceiveToIdle_DMA(&huart2, uart2_rx_dma_buffer, sizeof(uart2_rx_dma_buffer));
		__HAL_DMA_DISABLE_IT(&hdma_usart2_rx, DMA_IT_HT);
	}
}

void HAL_UART_ErrorCallback(UART_HandleTypeDef *huart)
{
	/* Framing/noise/overrun kills ReceiveToIdle DMA permanently; restart it. */
	if (huart->Instance == USART1)
	{
		HAL_UART_DMAStop(huart);
		HAL_UARTEx_ReceiveToIdle_DMA(&huart1, uart1_rx_dma_buffer, sizeof(uart1_rx_dma_buffer));
		__HAL_DMA_DISABLE_IT(&hdma_usart1_rx, DMA_IT_HT);
	}

	if (huart->Instance == USART2)
	{
		HAL_UART_DMAStop(huart);
		HAL_UARTEx_ReceiveToIdle_DMA(&huart2, uart2_rx_dma_buffer, sizeof(uart2_rx_dma_buffer));
		__HAL_DMA_DISABLE_IT(&hdma_usart2_rx, DMA_IT_HT);
	}
}

HAL_StatusTypeDef uart_send(UART_HandleTypeDef *huart, const uint8_t *data, uint16_t len)
{
	if ((huart == NULL) || (data == NULL) || (len == 0U))
	{
		return HAL_ERROR;
	}

	return HAL_UART_Transmit(huart, (uint8_t *)data, len, 1000);
}

HAL_StatusTypeDef uart_send_string(UART_HandleTypeDef *huart, const char *str)
{
	if ((huart == NULL) || (str == NULL))
	{
		return HAL_ERROR;
	}

	return uart_send(huart, (const uint8_t *)str, (uint16_t)strlen(str));
}

uint16_t uart_available(UART_HandleTypeDef *huart)
{
	struct rt_ringbuffer *ringbuffer = uart_get_ringbuffer(huart);

	if (ringbuffer == NULL)
	{
		return 0U;
	}

	return rt_ringbuffer_data_len(ringbuffer);
}

uint16_t uart_read(UART_HandleTypeDef *huart, uint8_t *data, uint16_t len)
{
	struct rt_ringbuffer *ringbuffer = uart_get_ringbuffer(huart);

	if ((ringbuffer == NULL) || (data == NULL) || (len == 0U))
	{
		return 0U;
	}

	return (uint16_t)rt_ringbuffer_get(ringbuffer, data, len);
}

void uart_flush(UART_HandleTypeDef *huart)
{
	struct rt_ringbuffer *ringbuffer = uart_get_ringbuffer(huart);

	if (ringbuffer == NULL)
	{
		return;
	}

	rt_ringbuffer_reset(ringbuffer);
}

void uart1_task(void)
{
	uint16_t uart1_data_len = rt_ringbuffer_data_len(&ring_buffer1);

	if (uart1_data_len > 0U)
	{
		uart1_data_len = rt_ringbuffer_get(&ring_buffer1, uart1_data_buf, uart1_data_len);
		uart_forward(&huart2, uart1_data_buf, uart1_data_len);
	}
}

void uart2_task(void)
{
	uint16_t uart2_data_len = rt_ringbuffer_data_len(&ring_buffer2);

	if (uart2_data_len > 0U)
	{
		uart2_data_len = rt_ringbuffer_get(&ring_buffer2, uart2_data_buf, uart2_data_len);
		uart_forward(&huart1, uart2_data_buf, uart2_data_len);
	}
}
