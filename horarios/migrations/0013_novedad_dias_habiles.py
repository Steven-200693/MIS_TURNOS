from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ('horarios', '0012_franja_duracion_horas'),
    ]

    operations = [
        migrations.AddField(
            model_name='novedad',
            name='dias_habiles',
            field=models.PositiveSmallIntegerField(default=15),
        ),
    ]
