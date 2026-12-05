import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface CompanyTrendSeries {
  key: string;
  label: string;
  color: string;
}

export default function CompanyTrendLineChart({
  data,
  series,
}: {
  data: Array<Record<string, string | number>>;
  series: CompanyTrendSeries[];
}) {
  if (data.length === 0 || series.length === 0) {
    return <p className="text-[13px] text-subtle py-8 text-center">No product trend data for this company.</p>;
  }

  const money = (value: number) => `₹${Number(value).toLocaleString('en-IN')}`;

  // Sales in one period only (the other periods are 0): a line has nothing to connect, so show each product as a bar with
  // its amount written on it.
  const periodsWithSales = data.filter((row) => series.some((item) => Number(row[item.key]) > 0)).length;
  if (periodsWithSales <= 1) {
    return (
      <div className="h-[320px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 24, right: 18, left: 4, bottom: 8 }}>
            <CartesianGrid stroke="rgb(var(--line-rgb) / .13)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="period" tick={{ fill: 'rgb(var(--muted))', fontSize: 11 }} axisLine={false} tickLine={false} />
            <YAxis
              tick={{ fill: 'rgb(var(--muted))', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(value: number) => `₹${Number(value).toLocaleString('en-IN', { notation: 'compact', maximumFractionDigits: 1 })}`}
            />
            <Tooltip
              contentStyle={{ border: '1px solid rgb(var(--line-rgb) / .13)', borderRadius: 10, boxShadow: 'var(--shadow)', background: 'rgb(var(--surface-2))', color: 'rgb(var(--fg))' }}
              formatter={(value: number, name: string) => [money(value), name]}
            />
            <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
            {series.map((item) => (
              <Bar key={item.key} dataKey={item.key} name={item.label} fill={item.color} radius={[6, 6, 0, 0]} maxBarSize={72}>
                <LabelList dataKey={item.key} position="top" formatter={(value: number) => (Number(value) > 0 ? money(value) : '')} style={{ fill: 'rgb(var(--fg))', fontSize: 11, fontWeight: 600 }} />
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  }

  return (
    <div className="h-[320px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 18, left: 4, bottom: 8 }}>
          <CartesianGrid stroke="rgb(var(--line-rgb) / .13)" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="period" tick={{ fill: 'rgb(var(--muted))', fontSize: 11 }} axisLine={false} tickLine={false} />
          <YAxis
            tick={{ fill: 'rgb(var(--muted))', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(value: number) => `₹${Number(value).toLocaleString('en-IN', { notation: 'compact', maximumFractionDigits: 1 })}`}
          />
          <Tooltip
            contentStyle={{ border: '1px solid rgb(var(--line-rgb) / .13)', borderRadius: 10, boxShadow: 'var(--shadow)', background: 'rgb(var(--surface-2))', color: 'rgb(var(--fg))' }}
            formatter={(value: number, name: string) => [`₹${Number(value).toLocaleString('en-IN')}`, name]}
          />
          <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
          {series.map((item) => (
            <Line
              key={item.key}
              type="monotone"
              dataKey={item.key}
              name={item.label}
              stroke={item.color}
              strokeWidth={2.5}
              dot={{ r: 3, fill: item.color, strokeWidth: 2, stroke: 'rgb(var(--surface-2))' }}
              activeDot={{ r: 5, strokeWidth: 2, stroke: 'rgb(var(--surface-2))' }}
              connectNulls
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
