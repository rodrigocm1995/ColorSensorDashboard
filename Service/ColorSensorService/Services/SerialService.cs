using System;
using System.IO.Ports;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Globalization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging;
using ColorSensorService.Hubs;

namespace ColorSensorService.Services
{
    public class SerialService
    {
        private readonly IHubContext<TelemetryHub> _hubContext;
        private readonly ILogger<SerialService> _logger;

        private SerialPort? _serialPort;
        private Thread? _readThread;
        private CancellationTokenSource? _simCts;
        private readonly object _lock = new object();

        // Estado actual de conexión
        private bool _isConnected = false;
        private string _activePortName = "";
        private int _activeBaudRate = 115200;

        // Últimas lecturas
        private double? _lastLux = null;
        private double? _lastX = null;
        private double? _lastY = null;

        public SerialService(
            IHubContext<TelemetryHub> hubContext,
            ILogger<SerialService> logger)
        {
            _hubContext = hubContext;
            _logger = logger;
        }

        // Obtiene puertos disponibles en el sistema + el SIMULADOR
        public string[] GetAvailablePorts()
        {
            var ports = SerialPort.GetPortNames();
            var list = new System.Collections.Generic.List<string>(ports);
            if (!list.Contains("SIMULATOR"))
            {
                list.Add("SIMULATOR");
            }
            return list.ToArray();
        }

        public (bool IsConnected, string PortName, int BaudRate) GetStatus()
        {
            lock (_lock)
            {
                return (_isConnected, _activePortName, _activeBaudRate);
            }
        }

        // Conectar al puerto seleccionado
        public void Connect(string portName, int baudRate)
        {
            lock (_lock)
            {
                if (_isConnected)
                {
                    throw new InvalidOperationException("Ya existe una conexión activa.");
                }

                _activePortName = portName;
                _activeBaudRate = baudRate;

                // Resetear lecturas anteriores
                _lastLux = null;
                _lastX = null;
                _lastY = null;

                if (portName == "SIMULATOR")
                {
                    _isConnected = true;
                    _simCts = new CancellationTokenSource();
                    Task.Run(() => SimulationLoop(_simCts.Token));

                    _hubContext.Clients.All.SendAsync("ReceiveStatus", new
                    {
                        isConnected = true,
                        portName = "SIMULATOR",
                        baudRate = baudRate
                    });
                    _hubContext.Clients.All.SendAsync("ReceiveTxLog", "[Sistema] Conectado al simulador del sensor de color OPT4048.");
                }
                else
                {
                    try
                    {
                        _serialPort = new SerialPort(portName, baudRate, Parity.None, 8, StopBits.One);
                        _serialPort.ReadTimeout = 500;
                        _serialPort.WriteTimeout = 500;
                        _serialPort.Open();

                        _isConnected = true;

                        _readThread = new Thread(ReadLoop)
                        {
                            IsBackground = true
                        };
                        _readThread.Start();

                        _hubContext.Clients.All.SendAsync("ReceiveStatus", new
                        {
                            isConnected = true,
                            portName = portName,
                            baudRate = baudRate
                        });
                        _hubContext.Clients.All.SendAsync("ReceiveTxLog", $"[Sistema] Conectado al puerto {portName} a {baudRate} bps.");
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError($"Error al conectar al puerto {portName}: {ex.Message}");
                        _isConnected = false;
                        _activePortName = "";
                        throw;
                    }
                }
            }
        }

        // Desconectar puerto activo
        public void Disconnect()
        {
            lock (_lock)
            {
                if (!_isConnected) return;

                _isConnected = false;

                if (_activePortName == "SIMULATOR")
                {
                    _simCts?.Cancel();
                    _simCts?.Dispose();
                    _simCts = null;
                }
                else
                {
                    try
                    {
                        if (_serialPort != null)
                        {
                            if (_serialPort.IsOpen)
                            {
                                _serialPort.Close();
                            }
                            _serialPort.Dispose();
                            _serialPort = null;
                        }
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError($"Error al cerrar el puerto: {ex.Message}");
                    }

                    if (_readThread != null && _readThread.IsAlive)
                    {
                        _readThread.Join(1000);
                        _readThread = null;
                    }
                }

                string prevPort = _activePortName;
                _activePortName = "";

                _hubContext.Clients.All.SendAsync("ReceiveStatus", new
                {
                    isConnected = false,
                    portName = "",
                    baudRate = _activeBaudRate
                });
                _hubContext.Clients.All.SendAsync("ReceiveTxLog", $"[Sistema] Desconectado del puerto {prevPort}.");
            }
        }

        // Bucle de lectura serial
        private void ReadLoop()
        {
            while (true)
            {
                lock (_lock)
                {
                    if (!_isConnected || _serialPort == null || !_serialPort.IsOpen)
                    {
                        break;
                    }
                }

                try
                {
                    string line = _serialPort.ReadLine();
                    if (!string.IsNullOrWhiteSpace(line))
                    {
                        string trimmed = line.Trim();
                        // Transmitir log de consola crudo en tiempo real
                        _hubContext.Clients.All.SendAsync("ReceiveData", trimmed);

                        // Parsear datos del sensor de color
                        ProcessLine(trimmed);
                    }
                }
                catch (TimeoutException)
                {
                    // Timeout esperado si no hay bytes, continuar leyendo
                }
                catch (Exception ex)
                {
                    _logger.LogError($"Error en lectura de puerto serie: {ex.Message}");
                    lock (_lock)
                    {
                        if (_serialPort == null || !_serialPort.IsOpen)
                        {
                            HandleUnexpectedDisconnection();
                            break;
                        }
                    }
                    Thread.Sleep(500);
                }
            }
        }

        // Bucle de simulación para generar un recorrido de colores continuo en el espacio CIE
        private async Task SimulationLoop(CancellationToken token)
        {
            double angle = 0.0;
            Random random = new Random();

            while (!token.IsCancellationRequested)
            {
                try
                {
                    angle += 0.08; // Incremento angular para el barrido de colores

                    // Generar un círculo suave en el plano CIE xy alrededor de un punto blanco/neutro
                    // El plano de cromaticidad tiene el blanco cerca de (0.33, 0.33)
                    double radius = 0.15 + 0.05 * Math.Sin(angle * 0.3); // Radio pulsante para explorar saturaciones
                    double simX = 0.33 + radius * Math.Cos(angle);
                    double simY = 0.35 + radius * Math.Sin(angle * 0.8);

                    // Limitar a los rangos físicos del diagrama para no graficar fuera
                    simX = Math.Clamp(simX, 0.1, 0.7);
                    simY = Math.Clamp(simY, 0.15, 0.8);

                    // Simular iluminación en Lux (de 50 a 1200)
                    double simLux = 400.0 + 350.0 * Math.Sin(angle * 0.5) + (random.NextDouble() - 0.5) * 10.0;
                    if (simLux < 0.0) simLux = 0.0;

                    // Formato exacto transmitido por el microcontrolador
                    // snprintf(result, sizeof(result), "Lux: %.2f | CIE(x,y): (%.4f, %.4f)\r\n", lux, x, y);
                    string line = string.Format(CultureInfo.InvariantCulture, "Lux: {0:F2} | CIE(x,y): ({1:F4}, {2:F4})", simLux, simX, simY);

                    // Transmitir los datos al frontend como si vinieran de UART
                    await _hubContext.Clients.All.SendAsync("ReceiveData", line, cancellationToken: token);

                    ProcessLine(line);

                    await Task.Delay(500, token);
                }
                catch (TaskCanceledException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    _logger.LogError($"Error en bucle de simulación: {ex.Message}");
                }
            }
        }

        // Procesar línea y extraer valores de color CIE y Lux
        private void ProcessLine(string line)
        {
            // Regex para extraer valores a partir de: "Lux: %.2f | CIE(x,y): (%.4f, %.4f)"
            var match = Regex.Match(line, @"Lux:\s*([0-9.]+)\s*\|\s*CIE\(x,y\):\s*\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)", RegexOptions.IgnoreCase);
            
            if (match.Success)
            {
                if (double.TryParse(match.Groups[1].Value, CultureInfo.InvariantCulture, out double lux) &&
                    double.TryParse(match.Groups[2].Value, CultureInfo.InvariantCulture, out double x) &&
                    double.TryParse(match.Groups[3].Value, CultureInfo.InvariantCulture, out double y))
                {
                    _lastLux = Math.Round(lux, 2);
                    _lastX = Math.Round(x, 4);
                    _lastY = Math.Round(y, 4);

                    // Calcular valores RGB correspondientes para previsualización
                    XyToRgb(_lastX.Value, _lastY.Value, out int r, out int g, out int b, out string hex);

                    // Emitir telemetría al frontend
                    _hubContext.Clients.All.SendAsync("ReceiveTelemetry", new
                    {
                        lux = _lastLux,
                        x = _lastX,
                        y = _lastY,
                        r = r,
                        g = g,
                        b = b,
                        hex = hex
                    });
                }
            }
        }

        // Conversor matemático CIE xy a sRGB
        private void XyToRgb(double x, double y, out int r, out int g, out int b, out string hex)
        {
            r = 0; g = 0; b = 0;
            hex = "#000000";

            if (y <= 0.0001) return;

            // Calcular XYZ asumiendo luminancia Y = 1.0 (para ver el color al máximo brillo)
            double Y = 1.0;
            double X = (x / y) * Y;
            double Z = ((1.0 - x - y) / y) * Y;

            // Matriz de transformación estándar XYZ a sRGB (D65)
            double rLinear =  3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
            double gLinear = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
            double bLinear =  0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

            // Clamping a cero
            rLinear = Math.Max(0.0, rLinear);
            gLinear = Math.Max(0.0, gLinear);
            bLinear = Math.Max(0.0, bLinear);

            // Escalar para evitar sobre-saturar y maximizar brillo en la pantalla
            double maxVal = Math.Max(rLinear, Math.Max(gLinear, bLinear));
            if (maxVal > 0.0)
            {
                rLinear /= maxVal;
                gLinear /= maxVal;
                bLinear /= maxVal;
            }

            // Aplicar corrección Gamma
            double rGamma = rLinear <= 0.0031308 ? 12.92 * rLinear : 1.055 * Math.Pow(rLinear, 1.0 / 2.4) - 0.055;
            double gGamma = gLinear <= 0.0031308 ? 12.92 * gLinear : 1.055 * Math.Pow(gLinear, 1.0 / 2.4) - 0.055;
            double bGamma = bLinear <= 0.0031308 ? 12.92 * bLinear : 1.055 * Math.Pow(bLinear, 1.0 / 2.4) - 0.055;

            // Convertir a bytes 0-255
            r = Math.Clamp((int)(rGamma * 255.0 + 0.5), 0, 255);
            g = Math.Clamp((int)(gGamma * 255.0 + 0.5), 0, 255);
            b = Math.Clamp((int)(bGamma * 255.0 + 0.5), 0, 255);

            hex = string.Format("#{0:X2}{1:X2}{2:X2}", r, g, b);
        }

        private void HandleUnexpectedDisconnection()
        {
            _isConnected = false;
            _activePortName = "";
            _hubContext.Clients.All.SendAsync("ReceiveStatus", new
            {
                isConnected = false,
                portName = "",
                baudRate = _activeBaudRate
            });
            _hubContext.Clients.All.SendAsync("ReceiveTxLog", "⚠️ [Sistema] Conexión perdida inesperadamente con el puerto.");
        }
    }
}
