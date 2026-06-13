using Microsoft.AspNetCore.Mvc;
using System;
using ColorSensorService.Services;

namespace ColorSensorService.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    public class TelemetryController : ControllerBase
    {
        private readonly SerialService _serialService;

        public TelemetryController(SerialService serialService)
        {
            _serialService = serialService;
        }

        [HttpGet("ports")]
        public IActionResult GetPorts()
        {
            try
            {
                return Ok(_serialService.GetAvailablePorts());
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpGet("status")]
        public IActionResult GetStatus()
        {
            try
            {
                var status = _serialService.GetStatus();
                return Ok(new
                {
                    isConnected = status.IsConnected,
                    portName = status.PortName,
                    baudRate = status.BaudRate
                });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpPost("connect")]
        public IActionResult Connect([FromBody] ConnectRequest request)
        {
            if (request == null || string.IsNullOrWhiteSpace(request.PortName))
            {
                return BadRequest(new { message = "Puerto COM inválido." });
            }

            try
            {
                _serialService.Connect(request.PortName, request.BaudRate);
                return Ok(new { message = $"Conectado exitosamente a {request.PortName}." });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpPost("disconnect")]
        public IActionResult Disconnect()
        {
            try
            {
                _serialService.Disconnect();
                return Ok(new { message = "Desconectado exitosamente del puerto COM." });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }
    }

    public class ConnectRequest
    {
        public string PortName { get; set; } = string.Empty;
        public int BaudRate { get; set; }
    }
}
