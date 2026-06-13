import {
  Component,
  OnInit,
  AfterViewInit,
  ViewChild,
  ElementRef,
  signal,
  effect,
  inject,
  computed
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TelemetryService } from './services/telemetry.service';
import { Chart, registerables } from 'chart.js';

// Angular Material Imports
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';

Chart.register(...registerables);

// Coordenadas límite aproximadas del espectro visible (Locus Espectral CIE 1931)
const SPECTRAL_LOCUS = [
  { x: 0.1741, y: 0.0050 }, { x: 0.1740, y: 0.0050 }, { x: 0.1730, y: 0.0052 }, { x: 0.1708, y: 0.0060 },
  { x: 0.1650, y: 0.0084 }, { x: 0.1600, y: 0.0116 }, { x: 0.1530, y: 0.0160 }, { x: 0.1478, y: 0.0215 },
  { x: 0.1390, y: 0.0350 }, { x: 0.1340, y: 0.0480 }, { x: 0.1263, y: 0.0646 }, { x: 0.1096, y: 0.1162 },
  { x: 0.0913, y: 0.1327 }, { x: 0.0743, y: 0.2150 }, { x: 0.0454, y: 0.2950 }, { x: 0.0235, y: 0.4125 },
  { x: 0.0082, y: 0.5384 }, { x: 0.0004, y: 0.6548 }, { x: 0.0139, y: 0.7502 }, { x: 0.0743, y: 0.8339 },
  { x: 0.1547, y: 0.8059 }, { x: 0.2296, y: 0.7543 }, { x: 0.3016, y: 0.6923 }, { x: 0.3731, y: 0.6245 },
  { x: 0.4441, y: 0.5547 }, { x: 0.5125, y: 0.4866 }, { x: 0.5752, y: 0.4242 }, { x: 0.6270, y: 0.3725 },
  { x: 0.6658, y: 0.3340 }, { x: 0.6915, y: 0.3083 }, { x: 0.7079, y: 0.2920 }, { x: 0.7190, y: 0.2809 },
  { x: 0.7260, y: 0.2740 }, { x: 0.7314, y: 0.2686 }, { x: 0.7347, y: 0.2653 }
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatToolbarModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatSelectModule,
    MatFormFieldModule,
    MatSnackBarModule,
  ],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css'],
})
export class AppComponent implements OnInit, AfterViewInit {
  public readonly telemetryService = inject(TelemetryService);
  private readonly snackBar = inject(MatSnackBar);

  // --- REFERENCIA AL CANVAS ---
  @ViewChild('cieChartCanvas') cieChartCanvas!: ElementRef<HTMLCanvasElement>;
  @ViewChild('terminalConsole') terminalConsole!: ElementRef<HTMLDivElement>;

  // --- ESTADO DE INTERFAZ ---
  public readonly availablePorts = signal<string[]>([]);
  public readonly selectedPort = signal<string>('');
  public readonly selectedBaudRate = signal<number>(115200);
  public readonly isDarkMode = signal<boolean>(false);

  // Baudios estándar
  public readonly baudRates = [9600, 19200, 38400, 57600, 115200];

  // Instancias de gráficos e imagen
  private cieChart!: Chart;
  private offscreenCieCanvas!: HTMLCanvasElement;

  // Renglones de telemetría calculados para la UI
  public readonly currentLux = computed(() => {
    const l = this.telemetryService.telemetry().lux;
    return l !== null ? l.toFixed(2) + ' Lux' : '-- Lux';
  });

  public readonly currentCoordinates = computed(() => {
    const x = this.telemetryService.telemetry().x;
    const y = this.telemetryService.telemetry().y;
    return x !== null && y !== null ? `(${x.toFixed(4)}, ${y.toFixed(4)})` : '(--, --)';
  });

  public readonly currentHexColor = computed(() => {
    return this.telemetryService.telemetry().hex || '#374151'; // Gris oscuro por defecto
  });

  // Estimar el nombre del color
  public readonly currentColorName = computed(() => {
    const x = this.telemetryService.telemetry().x;
    const y = this.telemetryService.telemetry().y;
    if (x === null || y === null) return 'Desconectado';
    return this.getApproximateColorName(x, y);
  });

  constructor() {
    // Escuchar cambios en la telemetría para mover el punto en la gráfica
    effect(() => {
      const data = this.telemetryService.telemetry();
      this.updateChartPoint(data.x, data.y);
    });

    // Auto-scroll de la terminal de logs
    effect(() => {
      const lines = this.telemetryService.terminalLines();
      if (lines.length > 0) {
        setTimeout(() => this.scrollToBottom(), 50);
      }
    });
  }

  ngOnInit() {
    this.loadPorts();
    this.generateOffscreenCieDiagram();
    document.body.classList.add('light-theme');
  }

  ngAfterViewInit() {
    this.initializeCieChart();
  }

  // Cargar puertos COM desde el backend
  public loadPorts() {
    this.telemetryService.getAvailablePorts().subscribe({
      next: (ports) => {
        this.availablePorts.set(ports);
        if (ports.length > 0 && !this.selectedPort()) {
          const defaultPort = ports.includes('SIMULATOR') ? 'SIMULATOR' : ports[0];
          this.selectedPort.set(defaultPort);
        }
      },
      error: () => {
        this.snackBar.open('Error al obtener puertos del backend', 'Cerrar', { duration: 3000 });
      },
    });
  }

  // Conectar serial / simulator
  public onConnect() {
    const port = this.selectedPort();
    const baud = this.selectedBaudRate();
    if (!port) return;

    this.telemetryService.connect(port, baud).subscribe({
      next: () => {
        this.snackBar.open(`Conectado a ${port}`, 'Cerrar', { duration: 3000 });
      },
      error: (err) => {
        const errorMsg = err.error?.message || err.message || 'Error desconocido';
        this.snackBar.open(`Error de conexión: ${errorMsg}`, 'Cerrar', { duration: 4000 });
      },
    });
  }

  // Desconectar
  public onDisconnect() {
    this.telemetryService.disconnect().subscribe({
      next: () => {
        this.snackBar.open('Desconectado exitosamente', 'Cerrar', { duration: 3000 });
      },
      error: (err) => {
        this.snackBar.open(`Error al desconectar: ${err.message}`, 'Cerrar', { duration: 3000 });
      },
    });
  }

  // Limpiar terminal
  public onClearConsole() {
    this.telemetryService.clearTerminal();
  }

  // Alterna entre tema claro y oscuro
  public onToggleTheme() {
    this.isDarkMode.update((v) => !v);
    const body = document.body;
    if (this.isDarkMode()) {
      body.classList.remove('light-theme');
    } else {
      body.classList.add('light-theme');
    }
    this.updateChartTheme();
  }

  // Pre-renderiza el diagrama CIE 1931 xy en un canvas offscreen con bordes suavizados (Anti-aliasing)
  private generateOffscreenCieDiagram() {
    const width = 800;  // Alta resolución para evitar pixelado
    const height = 900;
    
    // 1. Crear un canvas temporal para generar el gradiente cromático completo
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = width;
    tempCanvas.height = height;
    const tempCtx = tempCanvas.getContext('2d');
    if (!tempCtx) return;

    const imgData = tempCtx.createImageData(width, height);

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        // Mapear píxeles a coordenadas CIE xy
        const x = (px / width) * 0.8;
        const y = ((height - py) / height) * 0.9;
        
        const color = this.xyToRgb(x, y);
        const idx = (py * width + px) * 4;

        imgData.data[idx] = color.r;     // R
        imgData.data[idx + 1] = color.g; // G
        imgData.data[idx + 2] = color.b; // B
        imgData.data[idx + 3] = 255;     // Alfa (Opaco)
      }
    }
    tempCtx.putImageData(imgData, 0, 0);

    // 2. Crear el canvas offscreen definitivo con clipping suavizado nativo por hardware
    this.offscreenCieCanvas = document.createElement('canvas');
    this.offscreenCieCanvas.width = width;
    this.offscreenCieCanvas.height = height;
    const ctx = this.offscreenCieCanvas.getContext('2d');
    if (!ctx) return;

    // Generar locus suavizado con interpolación Catmull-Rom para lograr bordes redondos y estilizados
    const smoothLocus = this.interpolatePoints(SPECTRAL_LOCUS, 20);

    // Dibujar el camino del Locus Espectral (herradura)
    ctx.beginPath();
    const mapX = (cx: number) => (cx / 0.8) * width;
    const mapY = (cy: number) => (1.0 - (cy / 0.9)) * height;

    ctx.moveTo(mapX(smoothLocus[0].x), mapY(smoothLocus[0].y));
    for (let i = 1; i < smoothLocus.length; i++) {
      ctx.lineTo(mapX(smoothLocus[i].x), mapY(smoothLocus[i].y));
    }
    ctx.closePath();

    // Activar recorte (clipping). El navegador aplicará anti-aliasing nativo en el borde recortado.
    ctx.clip();

    // Dibujar el gradiente rectangular sobre la máscara de recorte
    ctx.drawImage(tempCanvas, 0, 0);
  }

  // Genera un conjunto densamente interpolado de puntos utilizando splines de Catmull-Rom para redondear el contorno
  private interpolatePoints(points: { x: number; y: number }[], stepsPerSegment: number = 20): { x: number; y: number }[] {
    if (points.length < 3) return points;
    const result: { x: number; y: number }[] = [];
    
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i === 0 ? 0 : i - 1];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[i === points.length - 2 ? points.length - 1 : i + 2];
      
      for (let step = 0; step < stepsPerSegment; step++) {
        const t = step / stepsPerSegment;
        const t2 = t * t;
        const t3 = t2 * t;
        
        // Catmull-Rom spline formula
        const x = 0.5 * (
          (2 * p1.x) +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3
        );
        
        const y = 0.5 * (
          (2 * p1.y) +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3
        );
        
        result.push({ x, y });
      }
    }
    result.push(points[points.length - 1]);
    return result;
  }

  // Algoritmo Ray-Casting para verificar si un punto está dentro de un polígono
  private isPointInPolygon(point: { x: number; y: number }, polygon: { x: number; y: number }[]): boolean {
    const x = point.x;
    const y = point.y;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = polygon[i].x, yi = polygon[i].y;
      const xj = polygon[j].x, yj = polygon[j].y;
      const intersect = ((yi > y) !== (yj > y)) &&
        (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  // Conversor matemático rápido de CIE xy a sRGB (brillo máximo)
  private xyToRgb(x: number, y: number): { r: number; g: number; b: number } {
    if (y <= 0.0001) return { r: 0, g: 0, b: 0 };

    const Y = 1.0;
    const X = (x / y) * Y;
    const Z = ((1.0 - x - y) / y) * Y;

    let rL =  3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
    let gL = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
    let bL =  0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

    rL = Math.max(0.0, rL);
    gL = Math.max(0.0, gL);
    bL = Math.max(0.0, bL);

    const maxVal = Math.max(rL, gL, bL);
    if (maxVal > 0) {
      rL /= maxVal;
      gL /= maxVal;
      bL /= maxVal;
    }

    const applyGamma = (c: number) =>
      c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;

    return {
      r: Math.min(255, Math.round(applyGamma(rL) * 255)),
      g: Math.min(255, Math.round(applyGamma(gL) * 255)),
      b: Math.min(255, Math.round(applyGamma(bL) * 255)),
    };
  }

  // Estimar el nombre de color para mejorar la experiencia del usuario
  private getApproximateColorName(x: number, y: number): string {
    const dWhite = Math.sqrt(Math.pow(x - 0.33, 2) + Math.pow(y - 0.33, 2));
    if (dWhite < 0.06) {
      if (x > 0.34 && y > 0.34) return 'Blanco Cálido / Amarillo Claro';
      return 'Blanco Neutro / Luz Día';
    }

    // Clasificación geométrica aproximada basada en el ángulo respecto al punto blanco (0.33, 0.33)
    const angle = Math.atan2(y - 0.33, x - 0.33) * (180 / Math.PI);
    const normAngle = angle < 0 ? angle + 360 : angle;

    if (normAngle >= 330 || normAngle < 25) {
      return x > 0.5 ? 'Rojo' : 'Rosa / Magenta';
    } else if (normAngle >= 25 && normAngle < 55) {
      return x > 0.48 ? 'Naranja' : 'Naranja Claro / Melocotón';
    } else if (normAngle >= 55 && normAngle < 100) {
      return 'Amarillo';
    } else if (normAngle >= 100 && normAngle < 175) {
      return 'Verde';
    } else if (normAngle >= 175 && normAngle < 220) {
      return 'Cian / Turquesa';
    } else if (normAngle >= 220 && normAngle < 290) {
      return 'Azul';
    } else {
      return 'Morado / Violeta';
    }
  }

  // Inicializar el gráfico Chart.js con la herradura CIE en el fondo
  private initializeCieChart() {
    const canvas = this.cieChartCanvas.nativeElement;
    const offscreen = this.offscreenCieCanvas;

    // Registrar plugin personalizado de Chart.js para pintar el fondo CIE
    const cieBackgroundPlugin = {
      id: 'cieBackground',
      beforeDraw: (chart: any) => {
        const ctx = chart.ctx;
        const { left, top, width, height } = chart.chartArea;
        // Dibujar la herradura pre-renderizada estirada perfectamente en el área de trazado
        ctx.drawImage(offscreen, left, top, width, height);
      }
    };

    this.cieChart = new Chart(canvas, {
      type: 'scatter',
      plugins: [cieBackgroundPlugin],
      data: {
        datasets: [
          {
            label: 'Lectura Actual',
            data: [] as { x: number; y: number }[],
            backgroundColor: '#ffffff',
            borderColor: '#000000',
            borderWidth: 2,
            pointRadius: 8,
            pointHoverRadius: 10,
            showLine: false,
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => {
                const x = context.parsed.x;
                const y = context.parsed.y;
                return x !== null && x !== undefined && y !== null && y !== undefined 
                  ? `CIE (x, y): (${x.toFixed(4)}, ${y.toFixed(4)})` 
                  : '';
              }
            }
          }
        },
        scales: {
          x: {
            min: 0.0,
            max: 0.8,
            title: {
              display: true,
              text: 'Coordenada x',
              font: { family: 'Plus Jakarta Sans', size: 12, weight: 'bold' }
            },
            ticks: {
              stepSize: 0.1,
              font: { family: 'Plus Jakarta Sans', size: 10 }
            }
          },
          y: {
            min: 0.0,
            max: 0.9,
            title: {
              display: true,
              text: 'Coordenada y',
              font: { family: 'Plus Jakarta Sans', size: 12, weight: 'bold' }
            },
            ticks: {
              stepSize: 0.1,
              font: { family: 'Plus Jakarta Sans', size: 10 }
            }
          }
        }
      }
    });

    this.updateChartTheme();
  }

  // Mueve el punto de la gráfica
  private updateChartPoint(x: number | null, y: number | null) {
    if (!this.cieChart) return;
    
    if (x === null || y === null) {
      this.cieChart.data.datasets[0].data = [];
    } else {
      this.cieChart.data.datasets[0].data = [{ x, y }];
      
      // Ajustar color del marcador del punto para que sea el complementario o resalte
      const color = this.telemetryService.telemetry();
      if (color.hex) {
        this.cieChart.data.datasets[0].backgroundColor = color.hex;
        // Usar borde blanco u oscuro según la claridad del color
        const brightness = (color.r || 0) * 0.299 + (color.g || 0) * 0.587 + (color.b || 0) * 0.114;
        this.cieChart.data.datasets[0].borderColor = brightness > 150 ? '#0f172a' : '#ffffff';
      }
    }
    
    this.cieChart.update('none');
  }

  // Actualizar colores de los ejes y rejilla según el tema
  private updateChartTheme() {
    if (!this.cieChart) return;
    
    const isDark = this.isDarkMode();
    const gridColor = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.08)';
    const textColor = isDark ? '#9ca3af' : '#4b5563';

    const xScale = this.cieChart.options.scales?.['x'] as any;
    if (xScale) {
      xScale.grid = { color: gridColor };
      if (xScale.ticks) {
        xScale.ticks.color = textColor;
      }
      if (xScale.title) {
        xScale.title.color = textColor;
      }
    }

    const yScale = this.cieChart.options.scales?.['y'] as any;
    if (yScale) {
      yScale.grid = { color: gridColor };
      if (yScale.ticks) {
        yScale.ticks.color = textColor;
      }
      if (yScale.title) {
        yScale.title.color = textColor;
      }
    }

    this.cieChart.update('none');
  }

  private scrollToBottom() {
    if (this.terminalConsole) {
      const el = this.terminalConsole.nativeElement;
      el.scrollTop = el.scrollHeight;
    }
  }
}
