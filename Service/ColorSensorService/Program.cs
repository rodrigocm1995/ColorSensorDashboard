using ColorSensorService.Services;
using ColorSensorService.Hubs;

var builder = WebApplication.CreateBuilder(args);

// 1. Configurar CORS para la aplicación Angular (local en puerto 4200)
builder.Services.AddCors(options =>
{
    options.AddPolicy("CorsPolicy", policy =>
    {
        policy.WithOrigins("http://localhost:4200")
              .AllowAnyHeader()
              .AllowAnyMethod()
              .AllowCredentials();
    });
});

// 2. Registrar servicios y SignalR
builder.Services.AddSingleton<SerialService>();
builder.Services.AddSignalR();
builder.Services.AddControllers();

var app = builder.Build();

app.UseCors("CorsPolicy");

app.UseAuthorization();

app.MapControllers();

// Mapear el hub de telemetría de SignalR
app.MapHub<TelemetryHub>("/hubs/telemetry");

app.Run();
